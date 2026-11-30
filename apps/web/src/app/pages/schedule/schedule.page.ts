import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { MatchCard, MatchCardTeam, MatchCardVariant, Tabs, TextField } from 'design-system';
import { AssetUrlService, PublicApiService } from 'api-client';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { LanguageService } from 'design-tokens';
import { TournamentContextService } from '../../core/tournament-context.service';
import {
  MATCH_STATUS_FILTERS,
  MatchStatusFilter,
  matchStatusFilterOf,
} from './match-status-filter';
import {
  CompetitionPhase,
  CompetitionScope,
  Match,
  RoundLabelLang,
  roundLabel,
} from 'shared-models';

const ALL_PHASES_TAB = 'all';
const KNOCKOUT_TAB = 'knockout';

interface ScopedPhase extends CompetitionPhase {
  scope: CompetitionScope;
}

interface ScheduleMatch extends Match {
  phase: ScopedPhase;
}

@Component({
  selector: 'app-schedule-page',
  imports: [MatchCard, Tabs, TextField, TranslocoPipe],
  templateUrl: './schedule.page.html',
  styleUrl: './schedule.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SchedulePage {
  private readonly api = inject(PublicApiService);
  private readonly context = inject(TournamentContextService);
  private readonly assetUrl = inject(AssetUrlService);
  private readonly languageService = inject(LanguageService);
  private readonly transloco = inject(TranslocoService);

  protected readonly loadStatus = signal<'scope' | 'phase' | 'ready' | 'error'>('scope');
  protected readonly categories = this.context.categories;
  protected readonly phases = signal<ScopedPhase[]>([]);
  protected readonly selectedPhaseId = signal('');
  private readonly matches = signal<ScheduleMatch[]>([]);
  protected readonly query = signal('');

  protected readonly matchesByDay = computed(() => {
    const days = new Map<string, { label: string; matches: ScheduleMatch[] }>();
    const unscheduled: ScheduleMatch[] = [];
    for (const match of this.filteredMatches()) {
      if (!match.timeSlot) {
        unscheduled.push(match);
        continue;
      }
      const date = new Date(match.timeSlot.startTime);
      // Local calendar day, matching the locale-formatted label below and
      // each match's own displayed kickoff time (formatKickoff) -- using the
      // UTC day here would split/merge matches inconsistently with what's
      // shown on screen whenever a match falls near local midnight.
      const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
      const entry = days.get(key) ?? {
        label: date.toLocaleDateString(this.languageService.language(), {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
        }),
        matches: [],
      };
      entry.matches.push(match);
      days.set(key, entry);
    }
    // filteredMatches() is already chronologically sorted, so insertion
    // order into the Map already reflects day order -- no extra sort needed
    // (and a string sort on the "year-month-day" key above would be wrong
    // since it isn't zero-padded).
    return {
      days: [...days.values()],
      unscheduled,
    };
  });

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
    const phaseId = this.selectedPhaseId();
    const sorted = this.matches()
      .filter((match) => phaseId === ALL_PHASES_TAB || match.phase.id === phaseId)
      .sort((a, b) => {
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

  constructor() {
    effect((onCleanup) => {
      const slug = this.context.slug();
      const selection = this.context.selectedScope();
      const scopes = selection === 'all' ? this.context.competitionScopes() : [selection];
      const separateDivisions = this.separateDivisions();
      this.loadStatus.set(scopes.length > 0 ? 'scope' : 'ready');
      this.phases.set([]);
      this.selectedPhaseId.set('');
      this.statusFilter.set(null);
      this.matches.set([]);
      if (!scopes.length) {
        return;
      }

      let active = true;
      onCleanup(() => {
        active = false;
      });
      void Promise.all(
        scopes.map(async (scope) => {
          const phases = await this.api.listPhases(
            slug,
            scope.categoryId,
            separateDivisions ? scope.divisionId : undefined,
          );
          return phases.map((phase) => ({ ...phase, scope }));
        }),
      ).then(
        (results) => {
          if (!active) return;
          const phases = results.flat();
          this.phases.set(phases);
          if (phases.length === 0) {
            this.loadStatus.set('ready');
            return;
          }
          const firstPhase = phases.find((phase) => phase.type !== 'KNOCKOUT') ?? phases[0];
          this.selectedPhaseId.set(selection === 'all' ? ALL_PHASES_TAB : firstPhase.id);
        },
        () => {
          if (!active) return;
          this.loadStatus.set('error');
        },
      );
    });

    effect((onCleanup) => {
      const slug = this.context.slug();
      const phases = this.phasesToLoad();
      this.context.lastMatchEvent();
      if (!phases.length) {
        return;
      }

      let active = true;
      onCleanup(() => {
        active = false;
      });
      void Promise.all(
        phases.map(async (phase) => {
          const matches = phase.knockoutBracket
            ? await this.api.listBracketMatches(slug, phase.knockoutBracket.id)
            : await this.api.listPhaseMatches(slug, phase.id);
          return matches.map((match) => ({ ...match, phase }));
        }),
      ).then(
        (results) => {
          if (!active) return;
          this.matches.set(results.flat());
          this.loadStatus.set('ready');
        },
        () => {
          if (!active) return;
          this.loadStatus.set('error');
        },
      );
    });
  }

  private readonly separateDivisions = computed(
    () => this.context.tournament()?.divisionsAsSeparateCompetitions ?? false,
  );
  private readonly showAllScopes = computed(() => this.context.selectedScope() === 'all');
  private readonly phasesToLoad = computed(() => {
    const phases = this.phases();
    if (this.showAllScopes()) {
      return phases;
    }
    return phases.filter((phase) => phase.id === this.selectedPhaseId());
  });

  // Every knockout phase sits under a single "Phases finales" tab, with its
  // own sub-picker when there are several (main cup, consolation...).
  private readonly knockoutPhases = computed(() =>
    this.phases().filter((phase) => phase.type === 'KNOCKOUT'),
  );
  protected readonly phaseOptions = computed(() => [
    ...(this.showAllScopes()
      ? [
          {
            value: ALL_PHASES_TAB,
            label: this.transloco.translate('shell.scope.all', {}, this.languageService.language()),
          },
        ]
      : []),
    ...this.phases()
      .filter((phase) => phase.type !== 'KNOCKOUT')
      .map((phase) => ({ value: phase.id, label: this.phaseOptionLabel(phase) })),
    ...(this.knockoutPhases().length > 0
      ? [
          {
            value: KNOCKOUT_TAB,
            label: this.transloco.translate(
              'schedule.knockoutTab',
              {},
              this.languageService.language(),
            ),
          },
        ]
      : []),
  ]);
  protected readonly phaseTab = computed(() =>
    this.knockoutPhases().some((phase) => phase.id === this.selectedPhaseId())
      ? KNOCKOUT_TAB
      : this.selectedPhaseId(),
  );
  protected readonly knockoutOptions = computed(() =>
    this.knockoutPhases().map((phase) => ({
      value: phase.id,
      label: this.phaseOptionLabel(phase),
    })),
  );

  protected onPhaseChange(phaseId: string): void {
    this.selectedPhaseId.set(phaseId === KNOCKOUT_TAB ? this.knockoutPhases()[0].id : phaseId);
    if (!this.showAllScopes()) {
      this.loadStatus.set('phase');
    }
  }

  protected scopeLabel(scope: CompetitionScope): string {
    const category = this.categories().find(({ id }) => id === scope.categoryId);
    if (!category || !this.showAllScopes()) return '';
    if (!this.separateDivisions()) return category.name;
    const division = category.divisions.find(({ id }) => id === scope.divisionId);
    const divisionName =
      division?.name ??
      this.transloco.translate('shell.scope.noDivision', {}, this.languageService.language());
    return `${category.name} · ${divisionName}`;
  }

  private phaseOptionLabel(phase: ScopedPhase): string {
    const scope = this.scopeLabel(phase.scope);
    return scope ? `${scope} · ${phase.name}` : phase.name;
  }

  protected onQueryChange(query: string): void {
    this.query.set(query);
  }

  protected variantFor(match: Match): MatchCardVariant {
    if (match.status === 'LIVE') {
      return 'live';
    }
    return match.score ? 'result' : 'upcoming';
  }

  protected formatKickoff(startTime: string): string {
    return new Date(startTime).toLocaleString(this.languageService.language(), {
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

  protected competitionLabel(match: ScheduleMatch): string {
    const scope = this.scopeLabel(match.phase.scope);
    const round = this.roundLabelFor(match);
    return scope ? `${scope} · ${round}` : round;
  }

  private roundLabelFor(match: ScheduleMatch): string {
    const lang = this.languageService.language() as RoundLabelLang;
    if (match.isThirdPlaceMatch) {
      return this.transloco.translate('home.competition.thirdPlace', {}, lang);
    }
    const bracket = match.phase.knockoutBracket;
    if (match.knockoutBracketId && bracket) {
      return roundLabel(Math.log2(bracket.size) - match.round, lang);
    }
    return this.transloco.translate('home.competition.round', { round: match.round }, lang);
  }
}
