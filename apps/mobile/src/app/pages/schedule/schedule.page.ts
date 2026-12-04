import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { AssetUrlService, PublicApiService } from 'api-client';
import { IonContent, IonLabel, IonSegment, IonSegmentButton } from '@ionic/angular/standalone';
import { MatchCard, MatchCardTeam, MatchCardVariant, TextField } from 'design-system';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { LanguageService } from 'design-tokens';
import {
  CompetitionPhase,
  CompetitionScope,
  Match,
  RoundLabelLang,
  roundLabel,
} from 'shared-models';
import { TournamentContextService } from '../../core/tournament-context.service';
import {
  MATCH_STATUS_FILTERS,
  MatchStatusFilter,
  matchStatusFilterOf,
} from './match-status-filter';

/** A phase with the category and the header pill (scope) it belongs to. */
type ScopedPhase = CompetitionPhase & { categoryId: string; scopeKey: string };

const ALL_TAB = 'all';
const POOLS_TAB = 'pools';
const KNOCKOUT_TAB = 'knockout';
// `knockout:<scope key>`: one competition under Phases finales (or poules).
const SCOPE_TAB_SEPARATOR = ':';

@Component({
  selector: 'app-schedule-page',
  imports: [
    IonContent,
    IonSegment,
    IonSegmentButton,
    IonLabel,
    MatchCard,
    TextField,
    TranslocoPipe,
  ],
  templateUrl: './schedule.page.html',
  styleUrl: './schedule.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SchedulePage {
  private readonly api = inject(PublicApiService);
  private readonly context = inject(TournamentContextService);
  private readonly assetUrl = inject(AssetUrlService);
  private readonly transloco = inject(TranslocoService);
  private readonly language = inject(LanguageService).language;

  protected readonly loading = signal(true);
  /** Categories come from the header (shared with the pills that filter them). */
  protected readonly categories = this.context.categories;
  /** Phases of the categories / levels picked in the header, tagged with their scope. */
  protected readonly phases = signal<ScopedPhase[]>([]);
  protected readonly selectedPhaseId = signal('');

  // Same tabs as apps/web's schedule.page.ts: Toutes, Phases de poules,
  // Phases finales, the last two with sub-tabs (Toutes, then one per level)
  // when there are several. selectedPhaseId() holds a tab or a phase id.
  protected readonly nonKnockoutPhases = computed(() =>
    this.phases().filter((phase) => phase.type !== 'KNOCKOUT'),
  );
  protected readonly knockoutPhases = computed(() =>
    this.phases().filter((phase) => phase.type === 'KNOCKOUT'),
  );
  protected readonly phaseTab = computed(() => {
    const selected = this.selectedPhaseId();
    const [tab] = selected.split(SCOPE_TAB_SEPARATOR);
    if (tab === POOLS_TAB || this.nonKnockoutPhases().some((p) => p.id === selected)) {
      return POOLS_TAB;
    }
    if (tab === KNOCKOUT_TAB || this.knockoutPhases().some((p) => p.id === selected)) {
      return KNOCKOUT_TAB;
    }
    return ALL_TAB;
  });
  private readonly tabPhases = computed(() => {
    const tab = this.phaseTab();
    return tab === POOLS_TAB
      ? this.nonKnockoutPhases()
      : tab === KNOCKOUT_TAB
        ? this.knockoutPhases()
        : [];
  });
  /**
   * Several competitions, one of them with several phases of the open kind
   * (e.g. « LDC » and « EP » per level): one sub-tab per competition, its
   * phases one level below -- rather than « U8 · Niveau 1 · LDC »,
   * « U8 · Niveau 1 · EP », « U8 · Niveau 2 · LDC »...
   */
  private readonly groupedByScope = computed(() => {
    const phases = this.tabPhases();
    const keys = new Set(phases.map((phase) => phase.scopeKey));
    return (
      keys.size > 1 &&
      [...keys].some((key) => phases.filter((phase) => phase.scopeKey === key).length > 1)
    );
  });
  private scopeTabValue(phase: ScopedPhase): string {
    return `${this.phaseTab()}${SCOPE_TAB_SEPARATOR}${phase.scopeKey}`;
  }
  /** The competition sub-tab the selection sits in (grouped tabs only). */
  protected readonly selectedScopeTab = computed(() => {
    const selected = this.selectedPhaseId();
    if (!this.groupedByScope() || selected.includes(SCOPE_TAB_SEPARATOR)) return selected;
    const phase = this.tabPhases().find((item) => item.id === selected);
    return phase ? this.scopeTabValue(phase) : selected;
  });
  /** Phases of the selected competition, below its sub-tab (2+ phases only). */
  protected readonly scopePhaseOptions = computed(() => {
    if (!this.groupedByScope()) return [];
    const scopeTab = this.selectedScopeTab();
    const [, scopeKey] = scopeTab.split(SCOPE_TAB_SEPARATOR);
    if (scopeKey === undefined) return [];
    const phases = this.tabPhases().filter((phase) => phase.scopeKey === scopeKey);
    if (phases.length < 2) return [];
    return [
      { value: scopeTab, label: this.transloco.translate('schedule.all', {}, this.language()) },
      ...phases.map((phase) => ({ value: phase.id, label: phase.name })),
    ];
  });
  /** Sub-tabs of the open tab: Toutes, then each level (none for a single phase). */
  protected readonly subPhaseOptions = computed(() => {
    const tab = this.phaseTab();
    const phases =
      tab === POOLS_TAB
        ? this.nonKnockoutPhases()
        : tab === KNOCKOUT_TAB
          ? this.knockoutPhases()
          : [];
    if (phases.length < 2) return [];
    const all = {
      value: tab,
      label: this.transloco.translate('schedule.all', {}, this.language()),
    };
    if (this.groupedByScope()) {
      const seen = new Set<string>();
      return [
        all,
        ...phases
          .filter((phase) => !seen.has(phase.scopeKey) && seen.add(phase.scopeKey))
          .sort((a, b) => this.scopeRank(a) - this.scopeRank(b))
          .map((phase) => ({
            // A competition with a single phase opens it directly.
            value:
              phases.filter((other) => other.scopeKey === phase.scopeKey).length > 1
                ? this.scopeTabValue(phase)
                : phase.id,
            label: this.scopeName(phase) ?? phase.name,
          })),
      ];
    }
    return [
      all,
      ...phases.map((phase) => ({ value: phase.id, label: this.levelLabel(phase, phases) })),
    ];
  });
  /** Phases whose matches are shown for the current selection. */
  private readonly shownPhases = computed(() => {
    const selected = this.selectedPhaseId();
    if (selected === ALL_TAB) return this.phases();
    const [tab, scopeKey] = selected.split(SCOPE_TAB_SEPARATOR);
    const ofTab =
      tab === POOLS_TAB
        ? this.nonKnockoutPhases()
        : tab === KNOCKOUT_TAB
          ? this.knockoutPhases()
          : null;
    if (ofTab) {
      return scopeKey === undefined ? ofTab : ofTab.filter((phase) => phase.scopeKey === scopeKey);
    }
    return this.phases().filter((phase) => phase.id === selected);
  });
  /** Several categories / levels on screen. */
  private readonly severalScopes = computed(
    () => new Set(this.phases().map((phase) => phase.scopeKey)).size > 1,
  );
  private readonly severalCategories = computed(
    () => new Set(this.phases().map((phase) => phase.categoryId)).size > 1,
  );

  /**
   * « U8 · Niveau 1 » (« Niveau 1 » when a single category is shown) -- the
   * phase name only when a scope has several of that kind.
   */
  private levelLabel(phase: ScopedPhase, siblings: ScopedPhase[]): string {
    const scope = this.scopeName(phase);
    const sameScope = siblings.filter((other) => other.scopeKey === phase.scopeKey).length;
    if (!scope) return phase.name;
    return sameScope > 1 ? `${scope} · ${phase.name}` : scope;
  }

  /** Header order: category, then division (Niveau 1 before Niveau 2). */
  private scopeRank(phase: ScopedPhase): number {
    const categories = this.categories();
    const index = categories.findIndex((item) => item.id === phase.categoryId);
    const division = (categories[index]?.divisions ?? []).findIndex(
      (item) => item.id === phase.divisionId,
    );
    return index * 1000 + division;
  }

  private scopeName(phase: ScopedPhase): string | null {
    const category = this.categories().find((item) => item.id === phase.categoryId);
    const division = category?.divisions.find((item) => item.id === phase.divisionId)?.name;
    const separated = this.context.tournament()?.divisionsAsSeparateCompetitions ?? false;
    const level = separated ? (division ?? null) : null;
    if (this.severalCategories()) {
      return level ? `${category?.name} · ${level}` : (category?.name ?? null);
    }
    return level;
  }
  protected readonly matches = signal<Match[]>([]);
  protected readonly query = signal('');

  /** Null = every match; otherwise only the matches under that button. */
  protected readonly statusFilter = signal<MatchStatusFilter | null>(null);
  protected readonly statusFilters = MATCH_STATUS_FILTERS;

  /** How many matches each button would show, given the current search. */
  protected readonly statusCounts = computed(() => {
    const counts: Record<MatchStatusFilter, number> = { upcoming: 0, live: 0, finished: 0 };
    for (const match of this.searchedMatches()) {
      counts[matchStatusFilterOf(match)]++;
    }
    return counts;
  });

  protected readonly filteredMatches = computed(() => {
    const filter = this.statusFilter();
    const matches = this.searchedMatches();
    return filter ? matches.filter((match) => matchStatusFilterOf(match) === filter) : matches;
  });

  protected toggleStatusFilter(filter: MatchStatusFilter): void {
    this.statusFilter.update((current) => (current === filter ? null : filter));
  }

  private readonly searchedMatches = computed(() => {
    const query = this.query().trim().toLowerCase();
    const sorted = [...this.matches()].sort((a, b) => {
      const aTime = a.timeSlot?.startTime ?? '';
      const bTime = b.timeSlot?.startTime ?? '';
      return aTime.localeCompare(bTime);
    });
    if (!query) {
      return sorted;
    }
    return sorted.filter(
      (match) =>
        match.homeTeam?.name.toLowerCase().includes(query) ||
        match.awayTeam?.name.toLowerCase().includes(query) ||
        match.officials.some((official) =>
          (official.referee
            ? `${official.referee.firstName} ${official.referee.lastName}`
            : (official.refereeingTeam?.name ?? '')
          )
            .toLowerCase()
            .includes(query),
        ),
    );
  });

  protected readonly matchesByDay = computed(() => {
    const days = new Map<string, { label: string; matches: Match[] }>();
    // Matches with no time slot yet (e.g. a knockout round not yet
    // scheduled) used to be silently dropped here instead of shown -- same
    // fix as public-web's schedule.page.ts, which surfaces these under
    // their own "Non planifié" section rather than hiding them.
    const unscheduled: Match[] = [];
    for (const match of this.filteredMatches()) {
      if (!match.timeSlot) {
        unscheduled.push(match);
        continue;
      }
      const date = new Date(match.timeSlot.startTime);
      // Local calendar day -- see docs/architecture in public-web's schedule.page.ts
      // for why UTC-day grouping would misfile matches near local midnight.
      const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
      const entry = days.get(key) ?? {
        label: date.toLocaleDateString(this.language(), {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
        }),
        matches: [],
      };
      entry.matches.push(match);
      days.set(key, entry);
    }
    return { days: [...days.values()], unscheduled };
  });

  constructor() {
    // Reloads whenever the header pills change (or the categories arrive).
    effect(() => {
      const scopes = this.context.selectedScopes();
      const categories = this.categories();
      untracked(() => void this.loadPhases(scopes, categories.length));
    });
    effect(() => {
      if (this.context.lastMatchEvent()) {
        void this.loadMatches();
      }
    });
  }

  private phasesToken = 0;

  private async loadPhases(scopes: CompetitionScope[], categoryCount: number): Promise<void> {
    const slug = this.context.slug();
    const token = ++this.phasesToken;
    if (categoryCount === 0) {
      this.loading.set(!this.context.tournament());
      this.phases.set([]);
      this.matches.set([]);
      return;
    }
    this.loading.set(true);
    try {
      const keys = new Set(scopes.map((scope) => scope.key));
      const categoryIds = [...new Set(scopes.map((scope) => scope.categoryId))];
      const lists = await Promise.all(
        categoryIds.map(async (categoryId) =>
          (await this.api.listPhases(slug, categoryId)).map((phase): ScopedPhase => ({
            ...phase,
            categoryId,
            scopeKey: this.context.scopeKeyOf(categoryId, phase.divisionId),
          })),
        ),
      );
      if (token !== this.phasesToken) return;
      const phases = lists.flat().filter((phase) => !phase.isSeedPhase && keys.has(phase.scopeKey));
      this.phases.set(phases);
      if (phases.length > 0) {
        const selected = this.selectedPhaseId();
        const stillThere =
          [ALL_TAB, POOLS_TAB, KNOCKOUT_TAB].includes(selected) ||
          phases.some(
            (phase) =>
              phase.id === selected || selected.endsWith(`${SCOPE_TAB_SEPARATOR}${phase.scopeKey}`),
          );
        this.selectedPhaseId.set(stillThere && selected ? selected : ALL_TAB);
        await this.loadMatches();
      } else {
        this.selectedPhaseId.set('');
        this.matches.set([]);
      }
    } finally {
      if (token === this.phasesToken) this.loading.set(false);
    }
  }

  protected async onPhaseChange(phaseId: string): Promise<void> {
    if (phaseId === this.selectedPhaseId()) {
      return;
    }
    this.selectedPhaseId.set(phaseId);
    await this.loadMatches();
  }

  /** Each bracket's number of rounds, for the round names (see competitionLabel). */
  private readonly roundsByBracket = computed(() => {
    const rounds = new Map<string, number>();
    for (const phase of this.phases()) {
      if (phase.knockoutBracket) {
        rounds.set(phase.knockoutBracket.id, Math.log2(phase.knockoutBracket.size));
      }
    }
    return rounds;
  });
  /** Each match's phase, for the level shown on its card. */
  private readonly phaseByMatch = signal(new Map<string, ScopedPhase>());

  // ion-segment's ionChange event types its value as SegmentValue (string |
  // number) | undefined, even though every value bound here is a string id.
  protected asString(value: string | number | undefined): string {
    return String(value ?? '');
  }

  protected onQueryChange(query: string): void {
    this.query.set(query);
  }

  private loadToken = 0;

  private async loadMatches(): Promise<void> {
    const slug = this.context.slug();
    const phases = this.shownPhases();
    const token = ++this.loadToken;
    const lists = await Promise.all(
      phases.map(async (phase) => ({
        phase,
        matches: phase.knockoutBracket
          ? await this.api.listBracketMatches(slug, phase.knockoutBracket.id)
          : await this.api.listPhaseMatches(slug, phase.id),
      })),
    );
    if (token !== this.loadToken) return;
    const byMatch = new Map<string, ScopedPhase>();
    for (const { phase, matches } of lists) {
      for (const match of matches) byMatch.set(match.id, phase);
    }
    this.phaseByMatch.set(byMatch);
    this.matches.set(lists.flatMap(({ matches }) => matches));
  }

  // ap-match-card is the shared design-system component web already uses
  // here (card box, background, badge) -- not a mobile-specific ion-item
  // row, so both platforms render matches identically.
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

  protected competitionLabel(match: Match): string {
    const lang = this.language() as RoundLabelLang;
    if (match.isThirdPlaceMatch) {
      return this.transloco.translate('home.competition.thirdPlace', {}, lang);
    }
    const phase = this.phaseByMatch().get(match.id);
    const level = this.severalScopes() && phase ? this.scopeName(phase) : null;
    const prefix = level ? `${level} · ` : '';
    const totalRounds = match.knockoutBracketId
      ? this.roundsByBracket().get(match.knockoutBracketId)
      : undefined;
    if (totalRounds !== undefined) {
      return prefix + roundLabel(totalRounds - match.round, lang);
    }
    return (
      prefix + this.transloco.translate('home.competition.round', { round: match.round }, lang)
    );
  }
}
