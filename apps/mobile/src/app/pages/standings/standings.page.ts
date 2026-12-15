import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { AssetUrlService, PublicApiService } from 'api-client';
import {
  IonButton,
  IonContent,
  IonItem,
  IonLabel,
  IonList,
  IonSegment,
  IonSegmentButton,
} from '@ionic/angular/standalone';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Badge, MatchCard, MatchCardTeam, MatchCardVariant } from 'design-system';
import { LanguageService } from 'design-tokens';
import {
  BracketView,
  CompetitionPhase,
  FinalRankingRow,
  Match,
  Qualification,
  QualificationTierColor,
  RoundLabelLang,
  Standings,
  buildBracketView,
  computeFinalRanking,
  qualificationTierColor,
} from 'shared-models';
import { OfflineCacheService } from '../../core/offline-cache.service';
import { TournamentContextService } from '../../core/tournament-context.service';
import { PublicPageCache } from '../../core/public-page-cache';

interface GroupStandings {
  groupId: string;
  groupName: string;
  /** The pool's level (division); absent in snapshots cached before levels. */
  divisionId?: string | null;
  /** Header pill (category / level) the pool belongs to. */
  levelKey?: string;
  standings: Standings;
  qualifications: Qualification[];
}

interface QualificationTier {
  label: string;
  color: string;
  soft: string;
}

interface BracketPageCard {
  match: Match;
  cardLabel: string;
}

/** One round-pager "screen" for a bracket -- a round's matches, laid out full-width and stacked. */
interface BracketPage {
  label: string;
  cards: BracketPageCard[];
}

type StandingsTab = 'all' | 'pools' | 'final' | 'ranking';
const ALL_LEVELS = 'all';

// Swipe tuning for the round-pager below: a horizontal drag has to clear
// this many px before release commits a page change (otherwise it snaps
// back), and this many px of initial movement before the gesture is
// classified horizontal vs vertical at all.
const SWIPE_THRESHOLD_PX = 60;
const DIRECTION_LOCK_PX = 10;

interface PagerDragState {
  phaseId: string;
  startX: number;
  startY: number;
  deltaPx: number;
  direction: 'horizontal' | 'vertical' | null;
}

// localStorage (OfflineCacheService) round-trips through JSON.stringify --
// a Map wouldn't survive that, so the cached snapshot keeps bracketByPhase
// as plain [phaseId, BracketView][] entries instead.
/** A phase with the header pill (category / level) it belongs to. */
type LevelPhase = CompetitionPhase & { levelKey?: string };

interface CachedStandingsSnapshot {
  phases: LevelPhase[];
  groupStandings: GroupStandings[];
  bracketByPhaseEntries: [string, BracketView][];
  finalRanking: FinalRankingRow[];
  /** Final ranking of each header pill (category / level). */
  rankingByLevelEntries?: [string, FinalRankingRow[]][];
}

/** What the tab showed when left, painted at once when coming back. */
interface StandingsPageSnapshot {
  phases: LevelPhase[];
  groupStandings: GroupStandings[];
  bracketByPhase: Map<string, BracketView>;
  finalRanking: FinalRankingRow[];
  rankingByLevel: Map<string, FinalRankingRow[]>;
  activeTab: StandingsTab;
  level: string;
}

@Component({
  selector: 'app-standings-page',
  imports: [
    TranslocoPipe,
    IonContent,
    IonSegment,
    IonSegmentButton,
    IonList,
    IonItem,
    IonLabel,
    Badge,
    MatchCard,
    IonButton,
  ],
  templateUrl: './standings.page.html',
  styleUrl: './standings.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StandingsPage {
  private readonly api = inject(PublicApiService);
  private readonly context = inject(TournamentContextService);
  private readonly assetUrl = inject(AssetUrlService);
  private readonly transloco = inject(TranslocoService);
  private readonly language = inject(LanguageService).language;
  private readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly cache = inject(OfflineCacheService);

  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);
  /** Categories come from the header, whose pills pick what is shown. */
  protected readonly categories = this.context.categories;
  protected readonly cachedAt = signal<number | null>(null);

  protected readonly activeTab = signal<StandingsTab>('pools');
  /** 'all' or a division id ("" for the teams without one). */
  protected readonly level = signal(ALL_LEVELS);
  private readonly rankingByLevel = signal(new Map<string, FinalRankingRow[]>());

  protected readonly phases = signal<LevelPhase[]>([]);
  protected readonly groupStandings = signal<GroupStandings[]>([]);
  protected readonly bracketByPhase = signal<Map<string, BracketView>>(new Map());
  protected readonly finalRanking = signal<FinalRankingRow[]>([]);

  // Round-pager position, one per bracket phase (a category can have several
  // knockout brackets, e.g. "Coupe Or"/"Coupe Argent", each paged
  // independently) -- keyed by phase id rather than a single signal so
  // paging one bracket never resets another's.
  protected readonly pageIndexByPhase = signal<Record<string, number>>({});

  // Height (px) of each bracket's currently active page, measured after
  // render and applied to its peeking (next) page below -- see
  // measureActivePageHeights' own doc comment for why this can't be pure
  // CSS (align-items: stretch alone stretches every round to the tallest
  // one *in the whole list*, e.g. round of 16, not to its own immediate
  // predecessor, which pushes a later round's peek too far down once
  // there's more than one round between it and the tallest).
  protected readonly activePageHeightPx = signal<Record<string, number>>({});

  protected readonly hasGroupStagePhase = computed(() => this.groupStandings().length > 0);

  protected readonly knockoutPhases = computed(() =>
    this.phases().filter((phase) => phase.type === 'KNOCKOUT' && phase.knockoutBracket),
  );
  protected readonly hasFinalPhase = computed(() => this.knockoutPhases().length > 0);
  // KNOCKOUT_ONLY category whose bracket hasn't been generated yet: neither
  // segment button exists, so the usual per-tab content blocks would all
  // stay silent -- shown instead of a blank screen.
  protected readonly hasNoTabsYet = computed(
    () => !this.hasGroupStagePhase() && !this.hasFinalPhase(),
  );
  // Every KNOCKOUT phase in this category, in tournament order -- used to
  // color-code and label the "Qualifié" badge once a pool's teams can be
  // routed to more than one tier (e.g. 1-2 -> LDC, 3-4 -> EP, 5 -> CF).
  // Unlike knockoutPhases above (which feeds the bracket tabs), this doesn't
  // require the bracket to already be generated -- a QualificationRule can
  // target a phase before its bracket exists.
  protected readonly qualificationTierPhases = computed(() =>
    this.phases()
      .filter((phase) => phase.type === 'KNOCKOUT')
      .sort((a, b) => a.position - b.position),
  );

  private readonly tierColorByPhaseId = computed(() => {
    const tiers = this.qualificationTierPhases();
    const map = new Map<string, QualificationTierColor>();
    tiers.forEach((phase, index) => {
      map.set(phase.id, qualificationTierColor(index, tiers.length));
    });
    return map;
  });
  // Same tabs as apps/web's standings page: Toutes, Phases de poules,
  // Phases finales, Classement final, then one sub-tab per level.
  /**
   * The header pills (category, or category + level) that have a phase, in
   * header order -- « Niveau 1 », or « U8 · Niveau 1 » with several categories.
   */
  protected readonly levels = computed(() => {
    const used = new Set(
      this.phases()
        .filter((phase) => !phase.isSeedPhase)
        .map((phase) => phase.levelKey ?? ''),
    );
    if (used.size < 2) return [];
    const scopes = this.context.competitionScopes().filter((scope) => used.has(scope.key));
    const severalCategories = new Set(scopes.map((scope) => scope.categoryId)).size > 1;
    const noDivision = this.transloco.translate('standings.noDivision', {}, this.language());
    return scopes.map((scope) => {
      const category = this.categories().find((item) => item.id === scope.categoryId);
      const division = category?.divisions.find((item) => item.id === scope.divisionId);
      const level = scope.key.endsWith('|none')
        ? category?.divisions.length && this.context.tournament()?.divisionsAsSeparateCompetitions
          ? noDivision
          : null
        : (division?.name ?? null);
      const name = severalCategories
        ? [category?.name, level].filter(Boolean).join(' · ')
        : (level ?? category?.name ?? '');
      return { key: scope.key, name };
    });
  });
  protected readonly levelOptions = computed(() =>
    this.levels().length > 1 && this.activeTab() !== 'all'
      ? [
          {
            value: ALL_LEVELS,
            label: this.transloco.translate('schedule.all', {}, this.language()),
          },
          ...this.levels().map((level) => ({ value: level.key, label: level.name })),
        ]
      : [],
  );
  private inLevel(levelKey: string | undefined): boolean {
    const level = this.level();
    return level === ALL_LEVELS || this.activeTab() === 'all' || (levelKey ?? '') === level;
  }
  private levelName(levelKey: string | undefined): string | null {
    if (this.levels().length < 2) return null;
    return this.levels().find((level) => level.key === (levelKey ?? ''))?.name ?? null;
  }
  /** Position of a level in the header (Niveau 1 before Niveau 2). */
  private levelRank(levelKey: string | undefined): number {
    const index = this.levels().findIndex((level) => level.key === (levelKey ?? ''));
    return index < 0 ? Number.MAX_SAFE_INTEGER : index;
  }
  protected readonly shownGroups = computed(() =>
    this.groupStandings()
      .filter((group) => this.inLevel(group.levelKey))
      .map((group, index) => ({ group, index }))
      .sort(
        (a, b) =>
          this.levelRank(a.group.levelKey) - this.levelRank(b.group.levelKey) || a.index - b.index,
      )
      .map(({ group }) => group),
  );
  /**
   * Phases finales, a level with several knockout phases (« LDC », « EP »):
   * one tab per name at the top, for every level shown -- rather than every
   * bracket stacked down the page.
   */
  protected readonly knockoutNameFilter = signal(ALL_LEVELS);
  protected readonly knockoutNameOptions = computed(() => {
    if (this.activeTab() !== 'final') return [];
    const phases = this.knockoutPhases().filter((phase) => this.inLevel(phase.levelKey));
    const perLevel = new Map<string, number>();
    for (const phase of phases)
      perLevel.set(phase.levelKey ?? '', (perLevel.get(phase.levelKey ?? '') ?? 0) + 1);
    if (![...perLevel.values()].some((count) => count > 1)) return [];
    return [
      { value: ALL_LEVELS, label: this.transloco.translate('schedule.all', {}, this.language()) },
      ...[...new Set(phases.map((phase) => phase.name))].map((name) => ({
        value: name,
        label: name,
      })),
    ];
  });
  private readonly shownKnockoutName = computed(() => {
    const chosen = this.knockoutNameFilter();
    return this.knockoutNameOptions().some((option) => option.value === chosen)
      ? chosen
      : ALL_LEVELS;
  });
  protected readonly shownKnockoutPhases = computed(() =>
    this.knockoutPhases()
      .filter((phase) => this.inLevel(phase.levelKey))
      .filter(
        (phase) =>
          this.shownKnockoutName() === ALL_LEVELS || phase.name === this.shownKnockoutName(),
      )
      .sort((a, b) => this.levelRank(a.levelKey) - this.levelRank(b.levelKey)),
  );
  /** « Niveau 1 · Poule A » while several levels are on screen. */
  protected groupTitle(group: GroupStandings): string {
    const level =
      this.level() === ALL_LEVELS || this.activeTab() === 'all'
        ? this.levelName(group.levelKey)
        : null;
    return level ? `${level} · ${group.groupName}` : group.groupName;
  }
  /** The level is enough under Phases finales -- the bracket name only when a level has several. */
  protected bracketTitle(phase: LevelPhase): string {
    const level = this.levelName(phase.levelKey);
    const sameLevel = this.knockoutPhases().filter(
      (other) => other.levelKey === phase.levelKey,
    ).length;
    if (!level) return phase.name;
    return sameLevel > 1 ? `${level} · ${phase.name}` : level;
  }
  /** One final ranking per level shown. */
  protected readonly rankingSections = computed(() => {
    const byLevel = this.rankingByLevel();
    const levels = this.levels();
    const keys = levels.length > 1 ? levels.map((level) => level.key) : [...byLevel.keys()];
    return keys
      .filter((key) => this.level() === ALL_LEVELS || key === this.level())
      .map((key) => {
        const rows = byLevel.get(key) ?? [];
        const podium =
          rows.length >= 3 ? { first: rows[0], second: rows[1], third: rows[2] } : null;
        return {
          key,
          label: levels.length > 1 ? (levels.find((level) => level.key === key)?.name ?? '') : '',
          podium,
          rest: podium ? rows.slice(3) : rows,
        };
      })
      .filter((section) => section.podium || section.rest.length > 0);
  });

  private readonly pageCache = inject(PublicPageCache);
  /** Requests still running (or failed): the snapshot left behind is then not fresh. */
  private pendingLoads = 0;
  private loadFailed = false;
  /** Next reload refreshes what the cache already shows: no loading screen. */
  private quietReload = false;

  constructor() {
    // Back on this tab: the last visit's tables at once, then the same
    // requests as a first visit refresh them -- unless left a few seconds ago
    // with no live event since (nothing can have changed).
    const restored = this.restoreFromCache();
    let skipFirstLoad = restored === 'fresh';
    this.quietReload = restored === 'stale';
    inject(DestroyRef).onDestroy(() => this.saveToCache());

    // Reloads whenever the header pills change (or the categories arrive).
    effect(() => {
      this.context.selectedScopes();
      const count = this.categories().length;
      if (skipFirstLoad) {
        skipFirstLoad = false;
        return;
      }
      untracked(() => void this.reload(count));
    });
    // Only events after this page opened: the first load has the earlier ones.
    let lastEvent = this.context.lastMatchEvent();
    effect(() => {
      const event = this.context.lastMatchEvent();
      if (event === lastEvent) return;
      lastEvent = event;
      void this.loadStandings();
    });
    // Re-measure whenever a bracket's active page changes (round navigation),
    // its data changes (category switch, realtime score update), or the
    // "Phase finale" tab itself becomes active. That last one matters on
    // first load: syncActiveTabToAvailability() can flip activeTab to
    // 'final' *after* bracketByPhase is already set (a KNOCKOUT_ONLY
    // category has no "Phase de poules" tab to land on first), so the
    // .standings-page__pager-track elements this effect measures don't
    // exist in the DOM yet the first time it runs -- without activeTab as a
    // tracked dependency, nothing re-triggers a measurement once they do
    // exist, and every peeking page silently keeps its dense (non-peeking)
    // layout until the pager is paged at least once by hand. Deferred one
    // frame so the new page has actually painted first (a freshly-navigated
    // -to or freshly-shown page's height isn't known until then).
    effect(() => {
      this.pageIndexByPhase();
      this.bracketByPhase();
      this.activeTab();
      requestAnimationFrame(() => this.measureActivePageHeights());
    });
  }

  // ap-match-card's own height isn't fixed (a "Terminé" badge, a forfeit
  // line, or a kickoff+venue footer all change it slightly), so the
  // peeking page's height can't be assumed from a constant -- it's read
  // directly off the currently active page's real rendered height instead
  // (see standings.page.scss's --peeking rule, which turns this into
  // justify-content: space-around spacing once applied).
  private measureActivePageHeights(): void {
    const tracks = this.elementRef.nativeElement.querySelectorAll<HTMLElement>(
      '.standings-page__pager-track[data-phase-id]',
    );
    const heights: Record<string, number> = {};
    tracks.forEach((track) => {
      const phaseId = track.dataset['phaseId'];
      if (!phaseId) {
        return;
      }
      const activePage = track.querySelector<HTMLElement>(
        `[data-page-index="${this.currentPageIndex(phaseId)}"]`,
      );
      if (activePage) {
        heights[phaseId] = activePage.getBoundingClientRect().height;
      }
    });
    this.activePageHeightPx.set(heights);
  }

  private cacheKey(): string {
    const keys = this.context
      .selectedScopes()
      .map(({ key }) => key)
      .sort();
    return `standings|${this.context.slug()}|${keys.join(',')}`;
  }

  private restoreFromCache(): 'fresh' | 'stale' | null {
    if (this.categories().length === 0) return null;
    const entry = this.pageCache.get<StandingsPageSnapshot>(this.cacheKey());
    if (!entry) return null;
    const cached = entry.value;
    this.phases.set(cached.phases);
    this.groupStandings.set(cached.groupStandings);
    this.bracketByPhase.set(cached.bracketByPhase);
    this.finalRanking.set(cached.finalRanking);
    this.rankingByLevel.set(cached.rankingByLevel);
    this.activeTab.set(cached.activeTab);
    this.level.set(cached.level);
    this.loading.set(false);
    return entry.fresh ? 'fresh' : 'stale';
  }

  private saveToCache(): void {
    // Offline data (cachedAt) or an error: nothing worth showing again.
    if (this.loading() || this.errorMessage() || this.cachedAt() !== null) return;
    if (this.categories().length === 0) return;
    this.pageCache.set<StandingsPageSnapshot>(
      this.cacheKey(),
      {
        phases: this.phases(),
        groupStandings: this.groupStandings(),
        bracketByPhase: this.bracketByPhase(),
        finalRanking: this.finalRanking(),
        rankingByLevel: this.rankingByLevel(),
        activeTab: this.activeTab(),
        level: this.level(),
      },
      this.pendingLoads === 0 && !this.loadFailed,
    );
  }

  private reloadToken = 0;

  private async reload(categoryCount: number): Promise<void> {
    const token = ++this.reloadToken;
    const quiet = this.quietReload;
    this.quietReload = false;
    if (categoryCount === 0) {
      this.loading.set(!this.context.tournament());
      return;
    }
    if (!quiet) this.loading.set(true);
    this.errorMessage.set(null);
    try {
      await this.loadStandings(token);
      // Back from the cache: keep the tab the visitor was on.
      if (token === this.reloadToken && !quiet) this.syncActiveTabToAvailability();
    } finally {
      if (token === this.reloadToken) this.loading.set(false);
    }
  }

  // The "Phase de poules" segment button doesn't exist for a KNOCKOUT_ONLY
  // category (no real pool phase to show, see hasGroupStagePhase) -- landing
  // there would leave nothing selected, so fall back to whichever tab this
  // category actually has.
  // A finished tournament opens on its final ranking instead.
  private syncActiveTabToAvailability(): void {
    this.level.set(ALL_LEVELS);
    if (this.context.tournament()?.isFinished && this.hasFinalPhase()) {
      this.activeTab.set('ranking');
      return;
    }
    this.activeTab.set(this.hasGroupStagePhase() ? 'pools' : 'final');
  }

  // One "page" per round -- the third-place match rides along on the last
  // page (same as the reference layout: final and petite finale share one
  // screen) rather than getting a page of its own.
  protected pagesFor(bracket: BracketView): BracketPage[] {
    const pages = bracket.rounds.map((round) => ({
      label: round.label,
      cards: round.matches.map((match, index) => ({
        match,
        // Only number cards when a round actually has more than one match
        // ("Quart de finale 1/2/3/4") -- a lone final doesn't need "Finale 1".
        cardLabel:
          round.matches.length > 1 ? `${round.singularLabel} ${index + 1}` : round.singularLabel,
      })),
    }));
    if (bracket.thirdPlaceMatch && pages.length > 0) {
      pages[pages.length - 1].cards.push({
        match: bracket.thirdPlaceMatch,
        cardLabel: this.transloco.translate('home.competition.thirdPlace'),
      });
    }
    // Placement matches ride along on the page of their round (places 5-8
    // semifinals with the semifinals...).
    for (const section of bracket.placementSections) {
      const index = bracket.rounds.findIndex((round) => round.round === section.round);
      const page = pages[index >= 0 ? index : pages.length - 1];
      section.matches.forEach((match, matchIndex) =>
        page?.cards.push({
          match,
          cardLabel:
            section.matches.length > 1 ? `${section.label} ${matchIndex + 1}` : section.label,
        }),
      );
    }
    return pages;
  }

  protected currentPageIndex(phaseId: string): number {
    return this.pageIndexByPhase()[phaseId] ?? 0;
  }

  // null (not 0) until measured -- 0 would flash the peeking page's cards
  // collapsed to zero height for one frame before the real measurement
  // lands, instead of just leaving the CSS default (natural height) until then.
  protected activePageHeight(phaseId: string): number | null {
    return this.activePageHeightPx()[phaseId] ?? null;
  }

  protected goToPage(phaseId: string, delta: number, pageCount: number): void {
    const next = Math.min(Math.max(this.currentPageIndex(phaseId) + delta, 0), pageCount - 1);
    this.pageIndexByPhase.update((map) => ({ ...map, [phaseId]: next }));
  }

  // --- Swipe (in addition to the ◁/▷ buttons above) ---
  // Only one bracket section can be actively touched at a time, so a single
  // signal is enough. Direction locks in on the first ~10px of movement
  // (see DIRECTION_LOCK_PX): once it reads as horizontal, the gesture owns
  // the pager (preventDefault stops the page itself from scrolling too);
  // once vertical, the drag is left alone and the page scrolls normally.
  protected readonly dragState = signal<PagerDragState | null>(null);

  protected onSwipeStart(event: TouchEvent, phaseId: string): void {
    const touch = event.touches[0];
    if (!touch) {
      return;
    }
    this.dragState.set({
      phaseId,
      startX: touch.clientX,
      startY: touch.clientY,
      deltaPx: 0,
      direction: null,
    });
  }

  protected onSwipeMove(event: TouchEvent, phaseId: string): void {
    const state = this.dragState();
    const touch = event.touches[0];
    if (!state || state.phaseId !== phaseId || !touch) {
      return;
    }
    const deltaPx = touch.clientX - state.startX;
    let direction = state.direction;
    if (!direction) {
      const deltaY = touch.clientY - state.startY;
      if (Math.abs(deltaPx) > DIRECTION_LOCK_PX || Math.abs(deltaY) > DIRECTION_LOCK_PX) {
        direction = Math.abs(deltaPx) > Math.abs(deltaY) ? 'horizontal' : 'vertical';
      }
    }
    if (direction === 'horizontal') {
      event.preventDefault();
    }
    this.dragState.set({ ...state, deltaPx, direction });
  }

  protected onSwipeEnd(phaseId: string, pageCount: number): void {
    const state = this.dragState();
    this.dragState.set(null);
    if (!state || state.phaseId !== phaseId || state.direction !== 'horizontal') {
      return;
    }
    if (state.deltaPx <= -SWIPE_THRESHOLD_PX) {
      this.goToPage(phaseId, 1, pageCount);
    } else if (state.deltaPx >= SWIPE_THRESHOLD_PX) {
      this.goToPage(phaseId, -1, pageCount);
    }
    // Short of the threshold: no page change, and clearing dragState above
    // already lets --drag fall back to 0 with the transition re-enabled --
    // the track visibly snaps back to the current page on its own.
  }

  protected onSwipeCancel(phaseId: string): void {
    const state = this.dragState();
    if (state?.phaseId === phaseId) {
      this.dragState.set(null);
    }
  }

  protected isDragging(phaseId: string): boolean {
    const state = this.dragState();
    return state?.phaseId === phaseId && state.direction === 'horizontal';
  }

  protected dragOffsetPx(phaseId: string): number {
    const state = this.dragState();
    return state?.phaseId === phaseId && state.direction === 'horizontal' ? state.deltaPx : 0;
  }

  // ap-match-card is the shared design-system component web already uses
  // (card box, background, badge) -- mirrors schedule.page.ts's own helpers
  // of the same name.
  protected variantFor(match: Match): MatchCardVariant {
    if (match.status === 'LIVE') {
      return 'live';
    }
    return match.score ? 'result' : 'upcoming';
  }

  protected formatKickoff(startTime: string): string {
    return new Date(startTime).toLocaleString(this.language(), {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  }

  protected teamCardInput(
    team: { name: string; logoUrl: string | null } | null,
    fallbackLabel: string | null,
  ): MatchCardTeam {
    return team
      ? { name: team.name, logoUrl: this.assetUrl.resolve(team.logoUrl) }
      : { name: fallbackLabel ?? '?' };
  }

  // ion-segment's ionChange event types its value as SegmentValue (string |
  // number) | undefined, even though every value bound here is a string id.
  protected asString(value: string | number | undefined): string {
    return String(value ?? '');
  }

  protected onTabChange(value: string | number | undefined): void {
    this.activeTab.set(value === 'final' || value === 'ranking' ? value : 'pools');
  }

  protected retry(): void {
    void this.reload(this.categories().length);
  }

  private async loadStandings(token = this.reloadToken): Promise<void> {
    this.pendingLoads++;
    try {
      await this.fetchStandings(token);
    } finally {
      this.pendingLoads--;
    }
  }

  private async fetchStandings(token: number): Promise<void> {
    const slug = this.context.slug();
    const scopes = this.context.selectedScopes();
    const keys = new Set(scopes.map((scope) => scope.key));
    const categoryIds = [...new Set(scopes.map((scope) => scope.categoryId))];
    const cacheKey = `standings:${slug}:${[...keys].sort().join(',')}`;
    try {
      const lists = await Promise.all(
        categoryIds.map(async (categoryId) =>
          (await this.api.listPhases(slug, categoryId)).map((phase): LevelPhase => ({
            ...phase,
            levelKey: this.context.scopeKeyOf(categoryId, phase.divisionId),
          })),
        ),
      );
      const phases = lists.flat().filter((phase) => keys.has(phase.levelKey ?? ''));

      const groupPhases = phases.filter((p) => p.type === 'GROUP_STAGE' && !p.isSeedPhase);
      const groupStandings = await Promise.all(
        groupPhases.flatMap((phase) =>
          phase.groups.map(async (group) => ({
            groupId: group.id,
            groupName: group.name,
            divisionId: phase.divisionId,
            levelKey: phase.levelKey,
            // Both at once, every group at once.
            ...(await Promise.all([
              this.api.getStandings(slug, group.id),
              this.api.getQualifications(slug, group.id),
            ]).then(([standings, qualifications]) => ({ standings, qualifications }))),
          })),
        ),
      );

      const knockoutPhases = phases.filter((p) => p.type === 'KNOCKOUT' && p.knockoutBracket);
      // Each bracket fetched once, all at once: for its view and the ranking.
      const allBracketMatches = await Promise.all(
        knockoutPhases.map(async (phase) => ({
          phase,
          matches: await this.api.listBracketMatches(slug, phase.knockoutBracket!.id),
        })),
      );
      const bracketByPhase = new Map<string, BracketView>();
      for (const { phase, matches } of allBracketMatches) {
        const totalRounds = Math.log2(phase.knockoutBracket!.size);
        bracketByPhase.set(
          phase.id,
          buildBracketView(matches, totalRounds, this.language() as RoundLabelLang),
        );
      }

      let finalRanking: FinalRankingRow[] = [];
      const rankingByLevel = new Map<string, FinalRankingRow[]>();
      if (knockoutPhases.length > 0) {
        finalRanking = computeFinalRanking(allBracketMatches, this.language() as RoundLabelLang);
        // Each level has its own final ranking: its teams never meet the other's.
        for (const key of new Set(knockoutPhases.map((phase) => phase.levelKey ?? ''))) {
          rankingByLevel.set(
            key,
            computeFinalRanking(
              allBracketMatches.filter(({ phase }) => (phase.levelKey ?? '') === key),
              this.language() as RoundLabelLang,
            ),
          );
        }
      }

      if (token !== this.reloadToken) return;
      this.phases.set(phases);
      this.groupStandings.set(groupStandings);
      this.bracketByPhase.set(bracketByPhase);
      this.pageIndexByPhase.set({});
      this.finalRanking.set(finalRanking);
      this.rankingByLevel.set(rankingByLevel);
      this.cachedAt.set(null);
      this.cache.set(cacheKey, {
        phases,
        groupStandings,
        bracketByPhaseEntries: [...bracketByPhase.entries()],
        finalRanking,
        rankingByLevelEntries: [...rankingByLevel.entries()],
      } satisfies CachedStandingsSnapshot);
    } catch (error) {
      this.loadFailed = true;
      const cached = this.cache.get<CachedStandingsSnapshot>(cacheKey);
      if (token !== this.reloadToken) return;
      if (this.cache.isNetworkFailure(error) && cached) {
        this.phases.set(cached.data.phases);
        this.groupStandings.set(cached.data.groupStandings);
        this.bracketByPhase.set(new Map(cached.data.bracketByPhaseEntries));
        this.pageIndexByPhase.set({});
        this.finalRanking.set(cached.data.finalRanking);
        this.rankingByLevel.set(
          new Map(cached.data.rankingByLevelEntries ?? [['', cached.data.finalRanking]]),
        );
        this.cachedAt.set(cached.cachedAt);
      } else if (!cached) {
        this.errorMessage.set('publicApp.loadStandings');
      }
    }
  }

  protected logoUrl(url: string | null | undefined): string | null {
    return this.assetUrl.resolve(url);
  }

  protected isQualified(group: GroupStandings, teamId: string): boolean {
    return group.qualifications.some((qualification) =>
      qualification.qualifiedTeams.some((team) => team.id === teamId),
    );
  }

  // Only meaningful once there's more than one knockout tier -- with just
  // one, the generic "Qualifié" badge (isQualified above) already says all
  // there is to say, no need to name it.
  protected qualificationTier(group: GroupStandings, teamId: string): QualificationTier | null {
    if (this.qualificationTierPhases().length < 2) {
      return null;
    }
    const qualification = group.qualifications.find((qual) =>
      qual.qualifiedTeams.some((team) => team.id === teamId),
    );
    if (!qualification) {
      return null;
    }
    const tierColor = this.tierColorByPhaseId().get(qualification.targetPhaseId);
    return tierColor ? { label: qualification.targetPhaseName, ...tierColor } : null;
  }

  // Row shading by position: the ranges the qualification rules send
  // through (e.g. 1st-2nd), known from the start -- unlike the "Qualifié"
  // badge (isQualified/qualificationTier above), which waits for the pool
  // scores to be validated: the API names no qualified team before.
  protected inQualifyingZone(group: GroupStandings, position: number): boolean {
    return group.qualifications.some(
      (qual) => position >= qual.fromPosition && position <= qual.toPosition,
    );
  }

  protected zoneTier(group: GroupStandings, position: number): QualificationTier | null {
    if (this.qualificationTierPhases().length < 2) {
      return null;
    }
    const qualification = group.qualifications.find(
      (qual) => position >= qual.fromPosition && position <= qual.toPosition,
    );
    if (!qualification) {
      return null;
    }
    const tierColor = this.tierColorByPhaseId().get(qualification.targetPhaseId);
    return tierColor ? { label: qualification.targetPhaseName, ...tierColor } : null;
  }
}
