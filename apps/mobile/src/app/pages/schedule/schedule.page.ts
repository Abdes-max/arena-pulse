import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { AssetUrlService, PublicApiService } from 'api-client';
import { IonContent, IonLabel, IonSegment, IonSegmentButton } from '@ionic/angular/standalone';
import { MatchCard, MatchCardTeam, MatchCardVariant, TextField } from 'design-system';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { LanguageService } from 'design-tokens';
import { Category, CompetitionPhase, Match, RoundLabelLang, roundLabel } from 'shared-models';
import { TournamentContextService } from '../../core/tournament-context.service';
import {
  MATCH_STATUS_FILTERS,
  MatchStatusFilter,
  matchStatusFilterOf,
} from './match-status-filter';

const ALL_TAB = 'all';
const POOLS_TAB = 'pools';
const KNOCKOUT_TAB = 'knockout';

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
  protected readonly categories = signal<Category[]>([]);
  protected readonly selectedCategoryId = signal('');
  protected readonly phases = signal<CompetitionPhase[]>([]);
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
    if (selected === POOLS_TAB || this.nonKnockoutPhases().some((p) => p.id === selected)) {
      return POOLS_TAB;
    }
    if (selected === KNOCKOUT_TAB || this.knockoutPhases().some((p) => p.id === selected)) {
      return KNOCKOUT_TAB;
    }
    return ALL_TAB;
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
    return [
      { value: tab, label: this.transloco.translate('schedule.all', {}, this.language()) },
      ...phases.map((phase) => ({ value: phase.id, label: this.levelLabel(phase, phases) })),
    ];
  });
  /** Phases whose matches are shown for the current selection. */
  private readonly shownPhases = computed(() => {
    const selected = this.selectedPhaseId();
    if (selected === ALL_TAB) return this.phases();
    if (selected === POOLS_TAB) return this.nonKnockoutPhases();
    if (selected === KNOCKOUT_TAB) return this.knockoutPhases();
    return this.phases().filter((phase) => phase.id === selected);
  });
  /** Several levels (divisions) in this category. */
  private readonly severalLevels = computed(
    () => new Set(this.phases().map((phase) => phase.divisionId)).size > 1,
  );

  /** « Niveau 1 » -- the phase name only when a level has several of that kind. */
  private levelLabel(phase: CompetitionPhase, siblings: CompetitionPhase[]): string {
    const division = this.divisionName(phase.divisionId);
    const sameLevel = siblings.filter((other) => other.divisionId === phase.divisionId).length;
    if (!division) return phase.name;
    return sameLevel > 1 ? `${division} · ${phase.name}` : division;
  }

  private divisionName(divisionId: string | null): string | null {
    if (!divisionId) return null;
    const category = this.categories().find((item) => item.id === this.selectedCategoryId());
    return category?.divisions.find((division) => division.id === divisionId)?.name ?? null;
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
    void this.loadCategories();
    effect(() => {
      if (this.context.lastMatchEvent()) {
        void this.loadMatches();
      }
    });
  }

  private async loadCategories(): Promise<void> {
    const slug = this.context.slug();
    this.loading.set(true);
    try {
      const categories = await this.api.listCategories(slug);
      this.categories.set(categories);
      if (categories.length > 0) {
        this.selectedCategoryId.set(categories[0].id);
        await this.loadPhases();
      }
    } finally {
      this.loading.set(false);
    }
  }

  protected async onCategoryChange(categoryId: string): Promise<void> {
    this.selectedCategoryId.set(categoryId);
    await this.loadPhases();
  }

  private async loadPhases(): Promise<void> {
    const slug = this.context.slug();
    const categoryId = this.selectedCategoryId();
    const phases = await this.api.listPhases(slug, categoryId);
    this.phases.set(phases);
    if (phases.length > 0) {
      this.selectedPhaseId.set(ALL_TAB);
      await this.loadMatches();
    } else {
      this.selectedPhaseId.set('');
      this.matches.set([]);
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
  private readonly phaseByMatch = signal(new Map<string, CompetitionPhase>());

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
    const byMatch = new Map<string, CompetitionPhase>();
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
    const level = this.severalLevels()
      ? this.divisionName(this.phaseByMatch().get(match.id)?.divisionId ?? null)
      : null;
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
