import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { Button, MatchCard, MatchCardTeam, MatchCardVariant, Tabs, TextField } from 'design-system';
import { AssetUrlService, PublicApiService } from 'api-client';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { LanguageService } from 'design-tokens';
import { TournamentContextService } from '../../core/tournament-context.service';
import { PublicPageCache } from '../../core/public-page-cache';
import { retryAfterMs } from '../../core/retry-after';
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
  placementMatchLabel,
  roundLabel,
} from 'shared-models';

const ALL_PHASES_TAB = 'all';
const POOLS_TAB = 'pools';
const KNOCKOUT_TAB = 'knockout';
// `knockout:<scope key>`: one competition under Phases finales (or poules).
const SCOPE_TAB_SEPARATOR = ':';
// A few requests at once: fast on a tab switch, far below the API's per
// client limit (300 per minute) even for a large tournament. A 429 still
// pauses every request until its Retry-After.
const MAX_CONCURRENT_REQUESTS = 4;
const UNKNOWN_MATCH_SWEEP_INTERVAL_MS = 60_000;

interface ScopedPhase extends CompetitionPhase {
  scope: CompetitionScope;
}

interface ScheduleMatch extends Match {
  phase: ScopedPhase;
}

interface ScheduleSnapshot {
  phases: ScopedPhase[];
  matchesByPhase: Map<ScopedPhase, ScheduleMatch[]>;
  selectedPhaseId: string;
  statusFilter: MatchStatusFilter | null;
}

function samePhases(previous: ScopedPhase[], next: CompetitionPhase[]): boolean {
  return (
    previous.length === next.length &&
    previous.every((phase, index) => {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { scope, ...rest } = phase;
      return JSON.stringify(rest) === JSON.stringify(next[index]);
    })
  );
}

interface ScopePhaseLists {
  slug: string;
  scopes: CompetitionScope[];
  all: boolean;
  separateDivisions: boolean;
  pending: Set<CompetitionScope>;
  failed: Set<CompetitionScope>;
  results: Map<CompetitionScope, ScopedPhase[]>;
}

interface MatchRefreshSession {
  slug: string;
  phases: ScopedPhase[];
  pending: Set<ScopedPhase>;
  loading: Set<ScopedPhase>;
  failed: Set<ScopedPhase>;
  nextSweepAt: number;
  sweepTimer?: ReturnType<typeof setTimeout>;
  /** Revalidating what the cache already shows: no loading message. */
  quiet: boolean;
}

@Component({
  selector: 'app-schedule-page',
  imports: [Button, MatchCard, Tabs, TextField, TranslocoPipe],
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
  private readonly pageCache = inject(PublicPageCache);

  private readonly listStatus = signal<'loading' | 'ready' | 'error'>('loading');
  private readonly matchStatus = signal<'loading' | 'ready' | 'error'>('ready');
  protected readonly loadStatus = computed(() => {
    if (this.listStatus() === 'error' || this.matchStatus() === 'error') return 'error';
    if (this.listStatus() === 'loading' && !this.phases().length) return 'scope';
    return this.listStatus() === 'loading' || this.matchStatus() === 'loading' ? 'phase' : 'ready';
  });
  protected readonly categories = this.context.categories;
  protected readonly phases = signal<ScopedPhase[]>([]);
  protected readonly selectedPhaseId = signal('');
  private readonly matchesByPhase = signal(new Map<ScopedPhase, ScheduleMatch[]>());
  private readonly matches = computed(() => [...this.matchesByPhase().values()].flat());
  private phaseLists?: ScopePhaseLists;
  private refreshSession?: MatchRefreshSession;
  private activeRequests = 0;
  private drainTimer?: ReturnType<typeof setTimeout>;
  private nextRequestAt = 0;
  private skipRevalidation = false;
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
      .filter(
        (match) =>
          phaseId === ALL_PHASES_TAB ||
          this.phasesForSelection(phaseId).some((phase) => phase.id === match.phase.id),
      )
      .sort((a, b) => {
        const aTime = a.timeSlot?.startTime ?? '';
        const bTime = b.timeSlot?.startTime ?? '';
        return (
          aTime.localeCompare(bTime) ||
          (a.timeSlot?.field.name ?? '').localeCompare(b.timeSlot?.field.name ?? '')
        );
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
    inject(DestroyRef).onDestroy(() => {
      this.saveToCache();
      clearTimeout(this.drainTimer);
      clearTimeout(this.refreshSession?.sweepTimer);
      this.refreshSession = undefined;
      this.phaseLists = undefined;
    });
    effect((onCleanup) => {
      const slug = this.context.slug();
      const selection = this.context.selectedScopes();
      const scopes = selection ?? [];
      const separateDivisions = this.separateDivisions();
      clearTimeout(this.refreshSession?.sweepTimer);
      this.refreshSession = undefined;
      this.matchStatus.set('ready');
      this.listStatus.set(scopes.length > 0 || selection === null ? 'loading' : 'ready');
      this.phases.set([]);
      this.selectedPhaseId.set('');
      this.statusFilter.set(null);
      this.matchesByPhase.set(new Map());
      if (!scopes.length) {
        return;
      }
      // Back on this tab: the last visit's matches at once, then the same
      // requests as a first visit refresh them (nothing live is skipped).
      const entry = this.pageCache.get<ScheduleSnapshot>(
        this.cacheKey(slug, scopes, separateDivisions),
      );
      const cached = entry?.value;
      // Left a few seconds ago, no live event since: nothing to refetch.
      this.skipRevalidation = entry?.fresh ?? false;
      if (cached) {
        this.phases.set(cached.phases);
        this.matchesByPhase.set(cached.matchesByPhase);
        this.selectedPhaseId.set(cached.selectedPhaseId);
        this.statusFilter.set(cached.statusFilter);
        this.listStatus.set('ready');
      }

      const lists: ScopePhaseLists = {
        slug,
        scopes,
        all: scopes.length > 1,
        separateDivisions,
        pending: new Set(scopes),
        failed: new Set(),
        results: new Map(
          scopes.map((scope) => [
            scope,
            (cached?.phases ?? []).filter((phase) => phase.scope.key === scope.key),
          ]),
        ),
      };
      if (!cached) lists.results.clear();
      if (this.skipRevalidation) lists.pending.clear();
      this.phaseLists = lists;
      onCleanup(() => {
        this.phaseLists = undefined;
      });
      void this.drainQueue();
    });

    effect(() => {
      const slug = this.context.slug();
      const phases = this.phasesToLoad();
      const current = this.refreshSession;
      // Additional scope lists can arrive while earlier match requests are in flight.
      if (
        current &&
        current.slug === slug &&
        current.phases.every((phase) => phases.includes(phase))
      ) {
        for (const phase of phases) {
          if (current.phases.includes(phase)) continue;
          current.pending.add(phase);
          current.loading.add(phase);
        }
        current.phases = phases;
        this.updateMatchStatus(current);
        void this.drainQueue();
        return;
      }
      clearTimeout(current?.sweepTimer);
      this.refreshSession = undefined;
      if (!phases.length) {
        this.matchStatus.set('ready');
        return;
      }

      const session: MatchRefreshSession = {
        slug,
        phases,
        pending: new Set(phases),
        loading: new Set(phases),
        failed: new Set(),
        nextSweepAt: 0,
        // Matches already on screen (cache, or a tab seen before): refresh
        // them without the loading message.
        quiet: untracked(() => phases.every((phase) => this.matchesByPhase().has(phase))),
      };
      if (this.skipRevalidation && session.quiet) {
        session.pending.clear();
        session.loading.clear();
      }
      this.skipRevalidation = false;
      this.refreshSession = session;
      this.updateMatchStatus(session);
      void this.drainQueue();
    });

    let lastBatch = this.context.lastMatchBatch();
    effect(() => {
      const batch = this.context.lastMatchBatch();
      if (batch === lastBatch) return;
      lastBatch = batch;
      untracked(() => this.refreshMatches(batch));
    });
  }

  private refreshMatches(matchIds: readonly string[]): void {
    const session = this.refreshSession;
    if (!session) return;

    const matchPhases = new Map<string, ScopedPhase>(
      this.matches().map((match) => [match.id, match.phase]),
    );
    for (const matchId of matchIds) {
      const phase = matchPhases.get(matchId);
      if (phase) {
        if (session.phases.includes(phase)) session.pending.add(phase);
      } else {
        this.scheduleUnknownMatchSweep(session);
      }
    }
    void this.drainQueue();
  }

  private scheduleUnknownMatchSweep(session: MatchRefreshSession): void {
    if (session.sweepTimer !== undefined) return;

    // SSE only carries the match ID. An unseen match may belong to any active
    // phase (or another competition), so coalesce such events into a sweep.
    session.sweepTimer = setTimeout(
      () => {
        session.sweepTimer = undefined;
        session.nextSweepAt = performance.now() + UNKNOWN_MATCH_SWEEP_INTERVAL_MS;
        for (const phase of session.phases) session.pending.add(phase);
        void this.drainQueue();
      },
      Math.max(0, session.nextSweepAt - performance.now()),
    );
  }

  /** Starts queued requests, a few at a time, scopes' phase lists first. */
  private drainQueue(): void {
    while (this.activeRequests < MAX_CONCURRENT_REQUESTS) {
      const delay = Math.ceil(this.nextRequestAt - performance.now());
      if (delay > 0) {
        // Rate limited (429): wait for Retry-After, then carry on.
        if (this.drainTimer === undefined) {
          this.drainTimer = setTimeout(() => {
            this.drainTimer = undefined;
            this.drainQueue();
          }, delay);
        }
        return;
      }
      const lists = this.phaseLists;
      const scope = lists?.pending.values().next().value;
      const session = this.refreshSession;
      const phase = session?.pending.values().next().value;
      let request: Promise<void>;
      if (lists && scope) request = this.loadScopePhases(lists, scope);
      else if (session && phase) request = this.loadMatches(session, phase);
      else return;
      this.activeRequests++;
      void request.finally(() => {
        this.activeRequests--;
        this.drainQueue();
      });
    }
  }

  private async loadScopePhases(lists: ScopePhaseLists, scope: CompetitionScope): Promise<void> {
    lists.pending.delete(scope);
    try {
      const phases = await this.api.listPhases(
        lists.slug,
        scope.categoryId,
        lists.separateDivisions ? scope.divisionId : undefined,
      );
      if (this.phaseLists !== lists) return;
      lists.failed.delete(scope);
      const previous = lists.results.get(scope);
      // Unchanged since the cached visit: keep the same objects, so the
      // matches already on screen stay attached to them.
      if (!previous || !samePhases(previous, phases)) {
        lists.results.set(
          scope,
          phases.map((phase) => ({ ...phase, scope })),
        );
        const ordered = lists.scopes.flatMap((item) => lists.results.get(item) ?? []);
        this.phases.set(ordered);
        this.matchesByPhase.update((current) => {
          const kept = new Map([...current].filter(([phase]) => ordered.includes(phase)));
          return kept.size === current.size ? current : kept;
        });
      }
      const selected = this.selectedPhaseId();
      if (this.phases().length && (!selected || !this.isKnownSelection(selected))) {
        this.selectedPhaseId.set(ALL_PHASES_TAB);
      }
    } catch (error) {
      this.applyRetryAfter(error);
      if (this.phaseLists !== lists) return;
      lists.failed.add(scope);
    }
    this.listStatus.set(lists.failed.size ? 'error' : lists.pending.size ? 'loading' : 'ready');
  }

  private async loadMatches(session: MatchRefreshSession, phase: ScopedPhase): Promise<void> {
    session.pending.delete(phase);
    try {
      const matches = phase.knockoutBracket
        ? await this.api.listBracketMatches(session.slug, phase.knockoutBracket.id)
        : await this.api.listPhaseMatches(session.slug, phase.id);
      if (this.refreshSession !== session) return;
      this.matchesByPhase.update((current) =>
        new Map(current).set(
          phase,
          matches.map((match) => ({ ...match, phase })),
        ),
      );
      session.failed.delete(phase);
    } catch (error) {
      this.applyRetryAfter(error);
      if (this.refreshSession !== session) return;
      session.failed.add(phase);
      // A failure while revalidating the cache says so (retry button).
      session.quiet = false;
    }
    session.loading.delete(phase);
    this.updateMatchStatus(session);
  }

  private updateMatchStatus(session: MatchRefreshSession): void {
    this.matchStatus.set(
      session.failed.size ? 'error' : session.loading.size && !session.quiet ? 'loading' : 'ready',
    );
  }

  /** A tab value still standing for something after the phases changed. */
  private isKnownSelection(value: string): boolean {
    if (value === ALL_PHASES_TAB) return true;
    const [tab] = value.split(SCOPE_TAB_SEPARATOR);
    return (
      (tab === POOLS_TAB && this.poolPhases().length > 0) ||
      (tab === KNOCKOUT_TAB && this.knockoutPhases().length > 0) ||
      this.phases().some((phase) => phase.id === value)
    );
  }

  private cacheKey(slug: string, scopes: CompetitionScope[], separate: boolean): string {
    return `schedule|${slug}|${separate}|${scopes.map(({ key }) => key).join(',')}`;
  }

  private saveToCache(): void {
    const lists = this.phaseLists;
    if (!lists || this.listStatus() !== 'ready' || !this.phases().length) return;
    this.pageCache.set<ScheduleSnapshot>(
      this.cacheKey(lists.slug, lists.scopes, lists.separateDivisions),
      {
        phases: this.phases(),
        matchesByPhase: this.matchesByPhase(),
        selectedPhaseId: this.selectedPhaseId(),
        statusFilter: this.statusFilter(),
      },
      this.activeRequests === 0 &&
        !lists.pending.size &&
        !this.refreshSession?.pending.size &&
        !this.refreshSession?.failed.size &&
        this.refreshSession?.sweepTimer === undefined,
    );
  }

  private applyRetryAfter(error: unknown): void {
    if (error instanceof HttpErrorResponse && error.status === 429) {
      this.nextRequestAt = Math.max(
        this.nextRequestAt,
        performance.now() + retryAfterMs(error.headers.get('Retry-After')),
      );
    }
  }

  protected retryLoad(): void {
    const lists = this.phaseLists;
    if (lists?.failed.size) {
      for (const scope of lists.failed) lists.pending.add(scope);
      lists.failed.clear();
      this.listStatus.set('loading');
    }
    const session = this.refreshSession;
    if (session?.failed.size) {
      for (const phase of session.failed) {
        session.loading.add(phase);
        session.pending.add(phase);
      }
      session.failed.clear();
      this.updateMatchStatus(session);
    }
    void this.drainQueue();
  }

  private readonly separateDivisions = computed(
    () => this.context.tournament()?.divisionsAsSeparateCompetitions ?? false,
  );
  private readonly showAllScopes = computed(() => (this.context.selectedScopes()?.length ?? 0) > 1);
  private readonly phasesToLoad = computed(() => {
    const phases = this.phases();
    if (this.showAllScopes() || this.selectedPhaseId() === ALL_PHASES_TAB) {
      return phases;
    }
    return this.phasesForSelection(this.selectedPhaseId());
  });

  /**
   * The phases a tab value stands for: Phases de poules / finales, one
   * competition inside them (`pools:<scope>`, `knockout:<scope>`) or a phase.
   */
  private phasesForSelection(value: string): ScopedPhase[] {
    const [tab, scopeKey] = value.split(SCOPE_TAB_SEPARATOR);
    const ofTab =
      tab === POOLS_TAB ? this.poolPhases() : tab === KNOCKOUT_TAB ? this.knockoutPhases() : null;
    if (!ofTab) return this.phases().filter((phase) => phase.id === value);
    return scopeKey === undefined ? ofTab : ofTab.filter((phase) => phase.scope.key === scopeKey);
  }

  // Three tabs: Toutes (every match), Phases de poules and Phases finales,
  // each of the last two with its own sub-tabs (Toutes, then one per level
  // or bracket) when there are several.
  private readonly poolPhases = computed(() =>
    this.phases().filter((phase) => phase.type !== 'KNOCKOUT'),
  );
  private readonly knockoutPhases = computed(() =>
    this.phases().filter((phase) => phase.type === 'KNOCKOUT'),
  );
  private translate(key: string): string {
    return this.transloco.translate(key, {}, this.languageService.language());
  }
  protected readonly phaseOptions = computed(() => [
    { value: ALL_PHASES_TAB, label: this.translate('shell.scope.all') },
    ...(this.poolPhases().length > 0
      ? [{ value: POOLS_TAB, label: this.translate('schedule.poolsTab') }]
      : []),
    ...(this.knockoutPhases().length > 0
      ? [{ value: KNOCKOUT_TAB, label: this.translate('schedule.knockoutTab') }]
      : []),
  ]);
  protected readonly phaseTab = computed(() => {
    const selected = this.selectedPhaseId();
    const [tab] = selected.split(SCOPE_TAB_SEPARATOR);
    if (tab === POOLS_TAB || this.poolPhases().some((phase) => phase.id === selected)) {
      return POOLS_TAB;
    }
    if (tab === KNOCKOUT_TAB || this.knockoutPhases().some((phase) => phase.id === selected)) {
      return KNOCKOUT_TAB;
    }
    // A single kind of phase (pools only, or knockout only): its tab is the
    // whole tournament, opened directly -- the phase row is hidden then
    // (« Toutes » + one choice filters nothing) and its own sub-tabs stay.
    if (this.poolPhases().length === 0 && this.knockoutPhases().length > 0) {
      return KNOCKOUT_TAB;
    }
    if (this.knockoutPhases().length === 0 && this.poolPhases().length > 0) {
      return POOLS_TAB;
    }
    return ALL_PHASES_TAB;
  });
  private readonly tabPhases = computed(() => {
    const tab = this.phaseTab();
    return tab === POOLS_TAB
      ? this.poolPhases()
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
    const keys = new Set(phases.map((phase) => phase.scope.key));
    return (
      keys.size > 1 &&
      [...keys].some((key) => phases.filter((phase) => phase.scope.key === key).length > 1)
    );
  });
  /** The competition sub-tab the selection sits in (grouped tabs only). */
  protected readonly selectedScopeTab = computed(() => {
    const selected = this.selectedPhaseId();
    // « Toutes » with a single kind of phase: the sub-tabs' own « Toutes »
    // (valued with that kind's tab, see phaseTab) is the one lit.
    if (selected === ALL_PHASES_TAB) return this.phaseTab();
    if (!this.groupedByScope() || selected.includes(SCOPE_TAB_SEPARATOR)) return selected;
    const phase = this.tabPhases().find((item) => item.id === selected);
    return phase ? this.scopeTabValue(phase) : selected;
  });
  private scopeTabValue(phase: ScopedPhase): string {
    return `${this.phaseTab()}${SCOPE_TAB_SEPARATOR}${phase.scope.key}`;
  }
  /** Phases of the selected competition, below its sub-tab (2+ phases only). */
  protected readonly scopePhaseOptions = computed(() => {
    if (!this.groupedByScope()) return [];
    const scopeTab = this.selectedScopeTab();
    const [, scopeKey] = scopeTab.split(SCOPE_TAB_SEPARATOR);
    if (scopeKey === undefined) return [];
    const phases = this.tabPhases().filter((phase) => phase.scope.key === scopeKey);
    if (phases.length < 2) return [];
    return [
      { value: scopeTab, label: this.translate('shell.scope.all') },
      ...phases.map((phase) => ({ value: phase.id, label: phase.name })),
    ];
  });
  /** Sub-tabs of the open tab (none for Toutes, or for a single phase). */
  protected readonly subPhaseOptions = computed(() => {
    const tab = this.phaseTab();
    const phases = this.tabPhases();
    if (phases.length < 2) return [];
    if (this.groupedByScope()) {
      const seen = new Set<string>();
      return [
        { value: tab, label: this.translate('shell.scope.all') },
        ...phases
          .filter((phase) => !seen.has(phase.scope.key) && seen.add(phase.scope.key))
          .map((phase) => {
            const sameScope = phases.filter((other) => other.scope.key === phase.scope.key);
            // A competition with a single phase opens it directly.
            return {
              value: sameScope.length > 1 ? this.scopeTabValue(phase) : phase.id,
              label: this.scopeLabel(phase.scope) || phase.name,
            };
          }),
      ];
    }
    return [
      { value: tab, label: this.translate('shell.scope.all') },
      // Already under Phases de poules / Phases finales: the level is enough
      // (the phase name only when a level has several of that kind).
      ...phases.map((phase) => ({ value: phase.id, label: this.subPhaseLabel(phase, phases) })),
    ];
  });

  protected onPhaseChange(phaseId: string): void {
    this.selectedPhaseId.set(phaseId);
  }

  protected scopeLabel(scope: CompetitionScope): string {
    const category = this.categories().find(({ id }) => id === scope.categoryId);
    if (!category || !this.showAllScopes()) return '';
    if (!this.separateDivisions()) return category.name;
    const division = category.divisions.find(({ id }) => id === scope.divisionId);
    if (!division && category.divisions.length === 0) return category.name;
    const divisionName =
      division?.name ??
      this.transloco.translate('shell.scope.noDivision', {}, this.languageService.language());
    return `${category.name} · ${divisionName}`;
  }

  private subPhaseLabel(phase: ScopedPhase, siblings: ScopedPhase[]): string {
    const scope = this.scopeLabel(phase.scope);
    const sameScope = siblings.filter((other) => other.scope.key === phase.scope.key).length;
    if (!scope) return phase.name;
    return sameScope > 1 ? `${scope} · ${phase.name}` : scope;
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
      if ((match.placementBase ?? 1) > 1) {
        return placementMatchLabel(bracket.size, match, lang);
      }
      return roundLabel(Math.log2(bracket.size) - match.round, lang);
    }
    return this.transloco.translate('home.competition.round', { round: match.round }, lang);
  }
}
