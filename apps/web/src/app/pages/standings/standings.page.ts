import { DecimalPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  WritableSignal,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  Badge,
  BracketMatch,
  MatchCard,
  MatchCardTeam,
  MatchCardVariant,
  Sparkles,
  Tabs,
} from 'design-system';
import { AssetUrlService, PublicApiService } from 'api-client';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { LanguageService } from 'design-tokens';
import { TournamentContextService } from '../../core/tournament-context.service';
import { PublicPageCache } from '../../core/public-page-cache';
import {
  BracketView,
  CompetitionPhase,
  CompetitionScope,
  FinalRankingRow,
  Match,
  Qualification,
  QualificationTierColor,
  RoundLabelLang,
  Standings,
  buildBracketView,
  computeFinalRanking,
  qualificationTierColor,
  setUnitForSport,
} from 'shared-models';
import { StandingsRequestQueue } from './standings-request-queue';

interface GroupStandings {
  groupId: string;
  groupName: string;
  standings?: Standings;
  qualifications: Qualification[];
  standingsError: boolean;
  qualificationsError: boolean;
}

interface QualificationTier {
  label: string;
  color: string;
  soft: string;
}

type Resource<T> =
  { status: 'ready'; value: T } | { status: 'loading'; value?: T } | { status: 'error'; value?: T };

interface ScopeSnapshot {
  phases: CompetitionPhase[];
  standingsByGroup: Map<string, Resource<Standings>>;
  qualificationsByGroup: Map<string, Resource<Qualification[]>>;
  matchesByBracket: Map<string, Resource<Match[]>>;
  completeBrackets: { phase: BracketPhase; matches: Match[] }[] | null;
  selectedTab: string;
}

type BracketPhase = CompetitionPhase & {
  knockoutBracket: NonNullable<CompetitionPhase['knockoutBracket']>;
};

interface BracketPageCard {
  match: Match;
  cardLabel: string;
}

/** One round-pager "screen" for a bracket -- a round's matches, laid out full-width and stacked. */
interface BracketPage {
  label: string;
  cards: BracketPageCard[];
}

/** Row height (px) used to size the bracket tree so every round column shares the same total height. */
const BRACKET_ROW_HEIGHT = 96;

// Swipe tuning for the mobile-width round-pager below: a horizontal drag
// has to clear this many px before release commits a page change
// (otherwise it snaps back), and this many px of initial movement before
// the gesture is classified horizontal vs vertical at all.
const SWIPE_THRESHOLD_PX = 60;
const DIRECTION_LOCK_PX = 10;

interface PagerDragState {
  phaseId: string;
  startX: number;
  startY: number;
  deltaPx: number;
  direction: 'horizontal' | 'vertical' | null;
}

const KNOCKOUT_TAB = 'knockout';

/** The view chosen once for every level when several are shown together. */
export type StandingsView = 'pools' | 'knockout' | 'final';

@Component({
  selector: 'app-standings-scope',
  imports: [Badge, BracketMatch, DecimalPipe, MatchCard, Sparkles, Tabs, TranslocoPipe],
  templateUrl: './standings.page.html',
  styleUrl: './standings.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StandingsScope {
  private readonly api = inject(PublicApiService);
  private readonly context = inject(TournamentContextService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly requests = inject(StandingsRequestQueue);
  private readonly pageCache = inject(PublicPageCache);
  private restoredFromCache = false;
  private refreshPending = false;
  private refreshing = false;

  readonly scope = input.required<CompetitionScope>();
  readonly label = input.required<string>();
  /** Set by the page when several levels are shown: one tab bar for all of them. */
  readonly view = input<StandingsView | null>(null);
  /**
   * Set by the page when several levels show their knockouts together: the
   * knockout phase (by name, e.g. « LDC ») picked once at the top for all of
   * them -- each level then has no tab bar of its own.
   */
  readonly knockoutName = input<string | null>(null);
  /** This level's knockout phase names, for the page's shared tab bar. */
  readonly knockoutNames = output<string[]>();

  // Sets sports (padel, tennis, volleyball, badminton): the table counts sets
  // won/lost and the games/points difference instead of goals.
  protected readonly isSets = computed(() => this.context.tournament()?.scoreFormat === 'SETS');
  protected readonly gameDiffKey = computed(() =>
    setUnitForSport(this.context.tournament()?.sportName ?? '') === 'points'
      ? 'pointDiff'
      : 'gameDiff',
  );

  private readonly assetUrl = inject(AssetUrlService);
  private readonly elementRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly languageService = inject(LanguageService);
  private readonly transloco = inject(TranslocoService);
  protected readonly language = this.languageService.language;

  protected readonly loadError = signal(false);
  private readonly phases = signal<CompetitionPhase[] | null>(null);
  protected readonly loading = computed(() => this.phases() === null && !this.loadError());
  private readonly standingsByGroup = signal(new Map<string, Resource<Standings>>());
  private readonly qualificationsByGroup = signal(new Map<string, Resource<Qualification[]>>());
  private readonly matchesByBracket = signal(new Map<string, Resource<Match[]>>());
  private readonly completeBrackets = signal<{ phase: BracketPhase; matches: Match[] }[] | null>(
    null,
  );
  protected readonly selectedTab = signal<string>('');

  protected readonly selectedGroups = computed<GroupStandings[]>(() => {
    const phase = this.groupStagePhases().find(({ id }) => id === this.selectedTab());
    return (phase?.groups ?? []).map((group) => {
      const standings = this.standingsByGroup().get(group.id);
      const qualifications = this.qualificationsByGroup().get(group.id);
      return {
        groupId: group.id,
        groupName: group.name,
        standings: standings?.value,
        qualifications: qualifications?.value ?? [],
        standingsError: standings?.status === 'error',
        qualificationsError: qualifications?.status === 'error',
      };
    });
  });

  // A language switch re-labels the fetched bracket matches locally.
  private readonly bracketByPhase = computed(() => {
    const lang = this.language() as RoundLabelLang;
    const map = new Map<string, BracketView>();
    for (const phase of this.knockoutPhases()) {
      const { id, size } = phase.knockoutBracket;
      const matches = this.matchesByBracket().get(id)?.value;
      if (matches) {
        map.set(phase.id, buildBracketView(matches, Math.log2(size), lang));
      }
    }
    return map;
  });

  protected readonly selectedBracket = computed(() =>
    this.bracketByPhase().get(this.selectedTab()),
  );

  protected readonly selectedBracketStatus = computed(() => {
    const phase = this.knockoutPhases().find(({ id }) => id === this.selectedTab());
    return phase
      ? (this.matchesByBracket().get(phase.knockoutBracket.id)?.status ?? 'loading')
      : null;
  });

  protected readonly finalRanking = computed<Resource<FinalRankingRow[]>>(() => {
    const statuses = this.knockoutPhases().map(
      (phase) => this.matchesByBracket().get(phase.knockoutBracket.id)?.status,
    );
    const failed = this.loadError() || statuses.includes('error');
    const brackets = this.completeBrackets();
    if (!brackets) return { status: failed ? 'error' : 'loading' };
    return {
      status: failed
        ? 'error'
        : statuses.every((status) => status === 'ready')
          ? 'ready'
          : 'loading',
      value: computeFinalRanking(brackets, this.language() as RoundLabelLang),
    };
  });

  // Round-pager position for the mobile-width bracket view below (one per
  // bracket phase) -- mirrors apps/mobile's own standings.page, kept
  // separate from selectedRoundView, which only drives the desktop
  // connected-tree's accordion focus.
  protected readonly pageIndexByPhase = signal<Record<string, number>>({});

  // Height (px) of the active page, measured after render and applied to
  // the peeking (next) page below -- see measureActivePageHeight's own
  // doc comment for why this can't be pure CSS.
  protected readonly activePageHeightPx = signal<Record<string, number>>({});

  protected readonly groupStagePhases = computed(() =>
    (this.phases() ?? []).filter((phase) => phase.type === 'GROUP_STAGE' && !phase.isSeedPhase),
  );
  protected readonly knockoutPhases = computed(() =>
    (this.phases() ?? []).filter(
      (phase): phase is BracketPhase => phase.type === 'KNOCKOUT' && !!phase.knockoutBracket,
    ),
  );

  // Every KNOCKOUT phase in this scope, in tournament order -- used to
  // color-code and label the "Qualifié" badge once a pool's teams can be
  // routed to more than one tier (e.g. 1-2 -> LDC, 3-4 -> EP, 5 -> CF).
  // Unlike knockoutPhases above (which feeds the bracket tabs), this doesn't
  // require the bracket to already be generated -- a QualificationRule can
  // target a phase before its bracket exists.
  protected readonly qualificationTierPhases = computed(() =>
    (this.phases() ?? [])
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

  // Every knockout bracket sits under a single "Phases finales" tab, with
  // its own sub-picker when there are several (main cup, consolation...).
  // selectedTab() keeps holding the actual bracket phase id.
  protected readonly tabs = computed(() => [
    ...this.groupStagePhases().map((phase) => ({ value: phase.id, label: phase.name })),
    ...(this.knockoutPhases().length > 0
      ? [
          {
            value: KNOCKOUT_TAB,
            label: this.transloco.translate('schedule.knockoutTab', {}, this.language()),
          },
        ]
      : []),
    ...(this.knockoutPhases().length > 0
      ? [
          {
            value: 'final',
            label: this.transloco.translate('standings.finalRankingTab', {}, this.language()),
          },
        ]
      : []),
  ]);

  protected readonly phaseTab = computed(() =>
    this.knockoutPhases().some((phase) => phase.id === this.selectedTab())
      ? KNOCKOUT_TAB
      : this.selectedTab(),
  );
  protected readonly knockoutOptions = computed(() =>
    this.knockoutPhases().map((phase) => ({ value: phase.id, label: phase.name })),
  );

  // Quick-jump row above the connected bracket tree, and also this bracket's
  // "accordion" focus state: clicking a round both scrolls it into view and
  // collapses every other round to a thin strip, letting the focused round's
  // own matches sit close together instead of stretched across the tree's
  // full shared height. Empty string means no round focused -- the full
  // connected tree, every round at its natural connector-aligned spacing.
  // Clicking the already-focused round again clears it back to that state.
  protected readonly selectedRoundView = signal('');
  protected readonly roundOptions = computed(() => {
    const bracket = this.selectedBracket();
    if (!bracket) {
      return [];
    }
    // "Vue complète" is a real, distinct tab value (not just re-clicking the
    // focused round) -- ap-tabs only emits valueChange when the clicked
    // value differs from the currently bound one, so toggling accordion
    // focus back off needs its own option rather than relying on a
    // click-to-deselect gesture on the same tab.
    const options = [
      { value: '', label: this.transloco.translate('standings.fullView', {}, this.language()) },
    ];
    options.push(
      ...bracket.rounds.map((round) => ({ value: String(round.round), label: round.label })),
    );
    if (bracket.thirdPlaceMatch) {
      options.push({
        value: 'third',
        label: this.transloco.translate('home.competition.thirdPlace', {}, this.language()),
      });
    }
    if (bracket.placementSections.length > 0) {
      options.push({
        value: 'placement',
        label: this.transloco.translate('standings.placementMatches', {}, this.language()),
      });
    }
    return options;
  });

  constructor() {
    this.destroyRef.onDestroy(() => this.saveToCache());
    effect(() => {
      const slug = this.context.slug();
      const scope = this.scope();
      const divisionId = this.context.tournament()?.divisionsAsSeparateCompetitions
        ? scope.divisionId
        : undefined;
      this.context.lastMatchEvent();
      // Left a few seconds ago, no live event since: nothing to refetch.
      if (untracked(() => this.restoreFromCache(slug, scope))) return;

      this.refreshPending = true;
      if (!this.refreshing) {
        void this.refreshStandings(slug, scope.categoryId, divisionId);
      }
    });
    // Clears the round quick-jump's focused round if it stops existing under
    // it (bracket/phase/category change) -- doesn't force a round to be
    // focused by default, unlike the old always-select-the-first-round
    // behaviour this replaces (see selectedRoundView's own doc comment).
    effect(() => {
      const options = this.roundOptions();
      const current = this.selectedRoundView();
      if (current && !options.some((option) => option.value === current)) {
        this.selectedRoundView.set('');
      }
    });
    // Re-measure whenever the active page changes (round navigation) or the
    // bracket's data changes (tab switch, realtime score update) --
    // deferred one frame so the new page has actually painted first.
    effect((onCleanup) => {
      this.pageIndexByPhase();
      if (this.selectedBracket()) {
        const frame = requestAnimationFrame(() => this.measureActivePageHeight());
        onCleanup(() => cancelAnimationFrame(frame));
      }
    });
  }

  private cacheKey(slug: string, scope: CompetitionScope): string {
    return `standings|${slug}|${scope.key}`;
  }

  /**
   * Back on this tab: the tables of the last visit at once, while the same
   * requests as a first visit refresh them (stale values stay shown while
   * loading, exactly as after a live score event).
   */
  private restoreFromCache(slug: string, scope: CompetitionScope): boolean {
    if (this.restoredFromCache) return false;
    this.restoredFromCache = true;
    const entry = this.pageCache.get<ScopeSnapshot>(this.cacheKey(slug, scope));
    if (!entry) return false;
    const cached = entry.value;
    this.phases.set(cached.phases);
    this.standingsByGroup.set(cached.standingsByGroup);
    this.qualificationsByGroup.set(cached.qualificationsByGroup);
    this.matchesByBracket.set(cached.matchesByBracket);
    this.completeBrackets.set(cached.completeBrackets);
    this.selectedTab.set(cached.selectedTab);
    return entry.fresh;
  }

  private saveToCache(): void {
    const phases = this.phases();
    if (!phases || this.loadError()) return;
    this.pageCache.set<ScopeSnapshot>(
      this.cacheKey(this.context.slug(), this.scope()),
      {
        phases,
        standingsByGroup: this.standingsByGroup(),
        qualificationsByGroup: this.qualificationsByGroup(),
        matchesByBracket: this.matchesByBracket(),
        completeBrackets: this.completeBrackets(),
        selectedTab: this.selectedTab(),
      },
      // Fresh only if every table is loaded (none pending or failed).
      !this.refreshing &&
        [this.standingsByGroup(), this.qualificationsByGroup(), this.matchesByBracket()].every(
          (resources) => [...resources.values()].every(({ status }) => status === 'ready'),
        ),
    );
  }

  // ap-match-card's own height isn't fixed (a "Terminé" badge, a forfeit
  // line, or a kickoff+venue footer all change it slightly), so the
  // peeking page's height can't be assumed from a constant -- it's read
  // directly off the currently active page's real rendered height instead
  // (see standings.page.scss's --peeking rule, which turns this into
  // justify-content: space-around spacing once applied). Each scope view
  // measures its own active bracket.
  private measureActivePageHeight(): void {
    const track = this.elementRef.nativeElement.querySelector<HTMLElement>(
      '.standings-page__pager-track[data-phase-id]',
    );
    const phaseId = track?.dataset['phaseId'];
    if (!track || !phaseId) {
      return;
    }
    const activePage = track.querySelector<HTMLElement>(
      `[data-page-index="${this.currentPageIndex(phaseId)}"]`,
    );
    if (activePage) {
      this.activePageHeightPx.update((map) => ({
        ...map,
        [phaseId]: activePage.getBoundingClientRect().height,
      }));
    }
  }

  private async refreshStandings(
    slug: string,
    categoryId: string,
    divisionId?: string | null,
  ): Promise<void> {
    // Coalesce events received while a snapshot is loading into one follow-up.
    this.refreshing = true;
    do {
      this.refreshPending = false;
      await this.loadStandings(slug, categoryId, divisionId);
    } while (this.refreshPending && !this.destroyRef.destroyed);
    this.refreshing = false;
  }

  private async loadStandings(
    slug: string,
    categoryId: string,
    divisionId?: string | null,
  ): Promise<void> {
    try {
      const phases = await this.requests.load(this.destroyRef, () =>
        this.api.listPhases(slug, categoryId, divisionId),
      );
      if (!phases || this.destroyRef.destroyed) {
        return;
      }
      this.phases.set(phases);
      this.loadError.set(false);

      // A finished tournament opens on its final ranking. Keep any still-valid
      // selection when scores refresh so an open bracket stays on screen.
      const selectedTab = this.selectedTab();
      const tabs = this.tabs();
      if (
        !tabs.some((tab) => tab.value === selectedTab) &&
        !this.knockoutPhases().some((phase) => phase.id === selectedTab)
      ) {
        const finished = this.context.tournament()?.isFinished;
        this.selectTab(
          finished && this.knockoutPhases().length > 0 ? 'final' : (tabs[0]?.value ?? ''),
        );
      }
    } catch {
      if (this.destroyRef.destroyed) {
        return;
      }
      this.loadError.set(true);
    }

    const detailLoads = [this.loadBracketSnapshot(slug, this.knockoutPhases())];
    for (const phase of this.groupStagePhases()) {
      for (const group of phase.groups) {
        detailLoads.push(
          this.loadDetail(this.standingsByGroup, group.id, () =>
            this.api.getStandings(slug, group.id),
          ),
          this.loadDetail(this.qualificationsByGroup, group.id, () =>
            this.api.getQualifications(slug, group.id),
          ),
        );
      }
    }
    await Promise.all(detailLoads);
  }

  private async loadBracketSnapshot(slug: string, phases: BracketPhase[]): Promise<void> {
    const ids = new Set(phases.map((phase) => phase.knockoutBracket.id));
    const previous = this.completeBrackets();
    if (
      previous &&
      (previous.length !== ids.size ||
        previous.some(({ phase }) => !ids.has(phase.knockoutBracket.id)))
    ) {
      this.completeBrackets.set(null);
    }
    await Promise.all(
      phases.map((phase) => {
        const { id } = phase.knockoutBracket;
        return this.loadDetail(this.matchesByBracket, id, () =>
          this.api.listBracketMatches(slug, id),
        );
      }),
    );
    if (this.destroyRef.destroyed || this.loadError()) return;

    // Publish a complete snapshot together so mixed generations never determine the podium.
    const snapshot: { phase: BracketPhase; matches: Match[] }[] = [];
    for (const phase of phases) {
      const resource = this.matchesByBracket().get(phase.knockoutBracket.id);
      if (resource?.status !== 'ready') return;
      snapshot.push({ phase, matches: resource.value });
    }
    this.completeBrackets.set(snapshot);
  }

  private async loadDetail<T>(
    resources: WritableSignal<Map<string, Resource<T>>>,
    id: string,
    operation: () => Promise<T>,
  ): Promise<void> {
    const previous = resources().get(id);
    if (previous?.status !== 'error') {
      resources.update((map) =>
        new Map(map).set(id, { value: previous?.value, status: 'loading' }),
      );
    }
    try {
      const value = await this.requests.load(this.destroyRef, operation);
      if (value !== undefined && !this.destroyRef.destroyed) {
        resources.update((map) => new Map(map).set(id, { value, status: 'ready' }));
      }
    } catch {
      if (!this.destroyRef.destroyed) {
        resources.update((map) =>
          new Map(map).set(id, { value: previous?.value, status: 'error' }),
        );
      }
    }
  }

  /** This level has nothing for the shared view (e.g. no knockout). */
  protected readonly viewUnavailable = computed(() => {
    const view = this.view();
    if (!view || this.phases() === null) return false;
    if (view === 'knockout' && this.knockoutName() !== null) {
      return !this.knockoutPhases().some((phase) => phase.name === this.knockoutName());
    }
    return view === 'pools'
      ? this.groupStagePhases().length === 0
      : this.knockoutPhases().length === 0;
  });

  private readonly followView = effect(() => {
    const view = this.view();
    const phases = this.phases();
    if (!view || phases === null) return;
    untracked(() => {
      const selected = this.selectedTab();
      const isKnockout = this.knockoutPhases().some((phase) => phase.id === selected);
      const isPools = this.groupStagePhases().some((phase) => phase.id === selected);
      if (view === 'pools' && !isPools) {
        this.selectTab(this.groupStagePhases()[0]?.id ?? '');
      } else if (view === 'knockout' && !isKnockout && this.knockoutPhases().length > 0) {
        this.selectTab(KNOCKOUT_TAB);
      } else if (view === 'final' && selected !== 'final') {
        this.selectTab('final');
      }
    });
  });

  private readonly reportKnockoutNames = effect(() => {
    if (this.phases() === null) return;
    const names = this.knockoutPhases().map((phase) => phase.name);
    untracked(() => this.knockoutNames.emit(names));
  });

  private readonly followKnockoutName = effect(() => {
    const name = this.knockoutName();
    if (name === null || this.view() !== 'knockout' || this.phases() === null) return;
    const phase = this.knockoutPhases().find((item) => item.name === name);
    untracked(() => {
      // A level without that phase shows « nothing for this view ».
      const target = phase?.id ?? '';
      if (this.selectedTab() !== target) this.selectTab(target);
    });
  });

  protected selectTab(tabId: string): void {
    this.selectedRoundView.set('');
    this.selectedTab.set(tabId === KNOCKOUT_TAB ? this.knockoutPhases()[0].id : tabId);
  }

  protected onRoundJump(value: string): void {
    this.selectedRoundView.set(value);
    if (value) {
      document
        .getElementById(`bracket-round-${this.selectedTab()}-${value}`)
        ?.scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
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

  protected bracketHeight(bracket: BracketView): number {
    const firstRoundCount = bracket.rounds[0]?.matches.length ?? 1;
    return firstRoundCount * BRACKET_ROW_HEIGHT;
  }

  // --- Mobile-width bracket view: one round per "page", stacked full-width
  // ap-match-card's instead of the desktop's connected tree (too dense once
  // columns start getting squeezed under ~768px). Mirrors
  // apps/mobile's own standings.page implementation of the same idea.

  // One "page" per round -- the third-place match rides along on the last
  // page (final and petite finale share one screen) rather than getting a
  // page of its own.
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
        cardLabel: this.transloco.translate('home.competition.thirdPlace', {}, this.language()),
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
    const roundCount = this.bracketByPhase().get(phaseId)?.rounds.length ?? 0;
    return Math.min(this.pageIndexByPhase()[phaseId] ?? 0, Math.max(0, roundCount - 1));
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
  // Mirrors apps/mobile's own standings.page implementation of the same idea.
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

  protected readonly podium = computed(() => {
    const ranking = this.finalRanking().value ?? [];
    if (ranking.length < 3) {
      return null;
    }
    const [first, second, third] = ranking;
    return { first, second, third };
  });

  protected readonly finalRankingRest = computed(() => {
    const ranking = this.finalRanking().value ?? [];
    return this.podium() ? ranking.slice(3) : ranking;
  });
}

@Component({
  selector: 'app-standings-page',
  imports: [StandingsScope, Tabs, TranslocoPipe],
  template: `
    @if (loading()) {
      <p>{{ 'shell.loading' | transloco }}</p>
    } @else {
      @if (sections().length > 1) {
        <!-- Every tab at the top, like the Matchs page: the view, then the level. -->
        <ap-tabs
          class="standings-page__shared-tabs"
          [label]="'schedule.phaseLabel' | transloco"
          [value]="sharedView()"
          [options]="sharedViewOptions()"
          (valueChange)="selectView($event)"
        />
        @if (levelOptions().length > 0) {
          <ap-tabs
            class="standings-page__shared-tabs"
            [label]="'standings.levelLabel' | transloco"
            [value]="levelFilter()"
            [options]="levelOptions()"
            (valueChange)="levelFilter.set($event)"
          />
        }
        @if (sharedKnockoutOptions().length > 0) {
          <!-- Once for every level shown, rather than one bar per level. -->
          <ap-tabs
            class="standings-page__shared-tabs"
            [label]="'schedule.knockoutTab' | transloco"
            [value]="sharedKnockoutName()"
            [options]="sharedKnockoutOptions()"
            (valueChange)="knockoutName.set($event)"
          />
        }
      }
      @for (section of shownSections(); track section.key) {
        <app-standings-scope
          [scope]="section.scope"
          [label]="section.label"
          [view]="section.view"
          [knockoutName]="sharedKnockoutOptions().length > 0 ? sharedKnockoutName() : null"
          (knockoutNames)="setKnockoutNames(section.scope.key, $event)"
        />
      } @empty {
        <p>{{ 'schedule.noCategories' | transloco }}</p>
      }
    }
  `,
  // The page's own tab bar when several levels are shown together.
  styles: `
    .standings-page__shared-tabs {
      display: block;
      margin-bottom: var(--ap-space-6);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StandingsPage {
  private readonly context = inject(TournamentContextService);
  private readonly language = inject(LanguageService).language;
  private readonly transloco = inject(TranslocoService);

  protected readonly loading = computed(() => this.context.selectedScopes() === null);
  /**
   * Shared by every level shown together. Toutes: each level's pools, then
   * its knockouts. A finished tournament opens on the final ranking.
   */
  protected readonly sharedView = signal<'all' | StandingsView>(
    this.context.tournament()?.isFinished ? 'final' : 'pools',
  );
  /** 'all' or one section's key. */
  protected readonly levelFilter = signal('all');
  private t(key: string): string {
    return this.transloco.translate(key, {}, this.language());
  }
  private viewName(view: StandingsView): string {
    return this.t(
      view === 'pools'
        ? 'standings.poolsTab'
        : view === 'knockout'
          ? 'standings.knockoutTab'
          : 'standings.finalRankingTab',
    );
  }
  protected readonly sharedViewOptions = computed(() => [
    { value: 'pools', label: this.t('schedule.poolsTab') },
    { value: 'knockout', label: this.t('schedule.knockoutTab') },
    { value: 'final', label: this.t('standings.finalRankingTab') },
  ]);
  /** Toutes, then one tab per level (« U8 · Niveau 1 · Phase de poules »). */
  protected readonly levelOptions = computed(() => {
    const view = this.sharedView();
    if (view === 'all') return [];
    return [
      { value: 'all', label: this.t('shell.scope.all') },
      ...this.sections().map((section) => ({
        value: section.key,
        label: section.label,
      })),
    ];
  });
  protected readonly shownSections = computed(() => {
    const sections = this.sections();
    if (sections.length < 2) {
      return sections.map((section) => ({ ...section, view: null as StandingsView | null }));
    }
    const view = this.sharedView();
    if (view === 'all') {
      return sections.flatMap((section) =>
        (['pools', 'knockout'] as const).map((item) => ({
          ...section,
          key: `${section.key}:${item}`,
          label: `${section.label} · ${this.viewName(item)}`,
          view: item as StandingsView | null,
        })),
      );
    }
    const level = this.levelFilter();
    return sections
      .filter((section) => level === 'all' || section.key === level)
      .map((section) => ({ ...section, view: view as StandingsView | null }));
  });

  protected selectView(view: string): void {
    this.sharedView.set(view as 'all' | StandingsView);
  }

  /** Knockout phase names of each level (scope key), as its view reports them. */
  private readonly knockoutNamesByScope = signal<ReadonlyMap<string, string[]>>(new Map());
  protected readonly knockoutName = signal<string | null>(null);
  protected setKnockoutNames(scopeKey: string, names: string[]): void {
    const current = this.knockoutNamesByScope().get(scopeKey);
    if (current && current.join('\n') === names.join('\n')) return;
    this.knockoutNamesByScope.update((map) => new Map(map).set(scopeKey, names));
  }
  /**
   * Phases finales with several levels shown: their knockout phases (« LDC »,
   * « EP »...) in one tab bar at the top, by name, when some level has more
   * than one.
   */
  protected readonly sharedKnockoutOptions = computed(() => {
    const shown = this.shownSections();
    if (this.sharedView() !== 'knockout' || shown.length < 2) return [];
    const byScope = this.knockoutNamesByScope();
    const lists = shown.map((section) => byScope.get(section.scope.key) ?? []);
    if (!lists.some((names) => names.length > 1)) return [];
    const names = [...new Set(lists.flat())];
    return names.map((name) => ({ value: name, label: name }));
  });
  protected readonly sharedKnockoutName = computed(() => {
    const options = this.sharedKnockoutOptions();
    const chosen = this.knockoutName();
    return options.some((option) => option.value === chosen) ? chosen! : (options[0]?.value ?? '');
  });

  protected readonly sections = computed(() => {
    const slug = this.context.slug();
    const selected = this.context.selectedScopes();
    if (selected === null) return [];
    if (selected.length === 0) return [];
    // Changing between Toutes and a single scope recreates the scope views,
    // including their selected phase, focused round and mobile bracket pager.
    if (selected.length === 1) {
      const scope = selected[0];
      return [{ key: `${slug}:selected:${scope.key}`, scope, label: '' }];
    }

    const categories = this.context.categories();
    const separateDivisions = this.context.tournament()?.divisionsAsSeparateCompetitions;
    const noDivision = this.transloco.translate('shell.scope.noDivision', {}, this.language());
    return selected.map((scope) => {
      const category = categories.find(({ id }) => id === scope.categoryId);
      const division = category?.divisions.find(({ id }) => id === scope.divisionId);
      const label =
        separateDivisions && (division || (category?.divisions.length ?? 0) > 0)
          ? `${category?.name ?? ''} · ${division?.name ?? noDivision}`
          : (category?.name ?? '');
      return { key: `${slug}:all:${scope.key}`, scope, label };
    });
  });
}
