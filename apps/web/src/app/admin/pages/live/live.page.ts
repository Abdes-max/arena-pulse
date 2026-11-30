import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Button, SetDraft, SetsInput } from 'design-system';
import { LanguageService } from 'design-tokens';
import { Match } from 'shared-models';
import { groupRotations, pickCurrentAndNext, Rotation } from '../../../pages/tv/tv-rotations';
import { AuthService } from '../../core/auth.service';
import { CompetitionFormatsService } from '../../core/competition-formats.service';
import { CompetitionPhase, TournamentDetail } from '../../core/models';
import { ScheduleService } from '../../core/schedule.service';
import { ScoresService } from '../../core/scores.service';
import { TournamentsService } from '../../core/tournaments.service';
import { showErrorsInSnackbar } from '../../../core/error-snackbar';

interface DraftScore {
  home: number;
  away: number;
  homePenalty: number;
  awayPenalty: number;
}

const FINISHED = new Set(['COMPLETED', 'FORFEITED', 'CANCELLED']);

interface PoolErrorBody {
  message?: string;
  code?: string;
}

interface MatchScope {
  competitionKey: string;
  categoryName: string;
  divisionName: string | null;
  categoryHasDivisions: boolean;
}

/**
 * "Jour J": the day-of score entry, one rotation ("série") at a time --
 * the one being played is opened and highlighted, every field's match is on
 * one screen with big +/- buttons (made for a phone at the side of the
 * pitch), and "Valider la série" records them all as final results in one
 * call instead of save-then-validate per match on the Scores page.
 */
@Component({
  selector: 'app-live-page',
  imports: [Button, SetsInput, TranslocoPipe],
  templateUrl: './live.page.html',
  styleUrl: './live.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LivePage {
  private readonly authService = inject(AuthService);
  private readonly tournamentsService = inject(TournamentsService);
  private readonly competitionFormatsService = inject(CompetitionFormatsService);
  private readonly scheduleService = inject(ScheduleService);
  private readonly scoresService = inject(ScoresService);
  private readonly languageService = inject(LanguageService);
  private readonly transloco = inject(TranslocoService);
  private readonly tournamentId =
    inject(ActivatedRoute).snapshot.paramMap.get('tournamentId') ?? '';

  protected readonly loading = signal(true);
  protected readonly saving = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  // Anomalies show in the red snackbar, not inline (see showErrorsInSnackbar).
  private readonly errorSnackbar = showErrorsInSnackbar(this.errorMessage);
  protected readonly apiError = signal<string | null>(null);
  private readonly apiErrorSnackbar = showErrorsInSnackbar(this.apiError, { translate: false });
  protected readonly matches = signal<Match[]>([]);
  protected readonly drafts = signal<Map<string, DraftScore>>(new Map());
  // Pools whose standing rule settles a draw with a shootout (knockout
  // matches always need a winner, see needsShootout).
  private readonly shootoutGroupIds = signal<Set<string>>(new Set());
  protected readonly shootoutSides = [
    { key: 'homePenalty' as const },
    { key: 'awayPenalty' as const },
  ];
  /** Match whose forfeit choices are unfolded. */
  protected readonly forfeitOpenId = signal<string | null>(null);

  // Sets sports (padel, tennis, volleyball, badminton): each match is a list
  // of sets instead of a +/- counter; the API recomputes the sets won.
  private readonly tournament = signal<TournamentDetail | null>(null);
  private readonly phases = signal<CompetitionPhase[]>([]);
  private readonly matchScopes = signal<Map<string, MatchScope>>(new Map());
  private readonly divisionsSeparate = signal(false);
  protected readonly isSetsFormat = computed(() => this.tournament()?.scoreFormat === 'SETS');
  protected readonly setsDrafts = signal<Map<string, SetDraft[]>>(new Map());
  protected readonly setsLabels = computed(() => {
    const lang = this.languageService.language();
    const t = (key: string) => this.transloco.translate(`admin.scores.sets.${key}`, {}, lang);
    return {
      set: t('set'),
      home: t('home'),
      away: t('away'),
      add: t('add'),
      remove: t('remove'),
    };
  });
  /** Rotation the organizer opened by hand; null = follow the one being played. */
  protected readonly openedStart = signal<string | null>(null);

  protected readonly rotations = computed(() =>
    groupRotations(this.matches(), (match) => this.matchScopes().get(match.id)?.competitionKey),
  );
  private readonly pickedByCompetition = computed(() => {
    const groups = new Map<string, Rotation[]>();
    for (const rotation of this.rotations()) {
      const key = rotation.competitionKey ?? '';
      groups.set(key, [...(groups.get(key) ?? []), rotation]);
    }
    return new Map(
      [...groups].map(([key, rotations]) => [key, pickCurrentAndNext(rotations, new Date())]),
    );
  });
  /** False before the focused rotation has kicked off -- its badge then reads "À suivre". */
  protected isFocus(rotation: Rotation): boolean {
    const picked = this.pickedByCompetition().get(rotation.competitionKey ?? '');
    return (picked?.current ?? picked?.next)?.key === rotation.key;
  }

  protected focusIsCurrent(rotation: Rotation): boolean {
    return (
      this.pickedByCompetition().get(rotation.competitionKey ?? '')?.current?.key === rotation.key
    );
  }

  protected isOpen(rotation: Rotation): boolean {
    return this.openedStart() === null
      ? this.isFocus(rotation)
      : this.openedStart() === rotation.key;
  }

  protected readonly openStart = computed(
    () =>
      this.openedStart() ??
      this.rotations().find((rotation) => this.isFocus(rotation))?.key ??
      null,
  );

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    const organizationId = this.authService.organizations()[0]?.id;
    if (!organizationId) {
      return;
    }
    try {
      const [tournament, categories] = await Promise.all([
        this.tournamentsService.getTournament(organizationId, this.tournamentId),
        this.tournamentsService.listCategories(organizationId, this.tournamentId),
      ]);
      this.tournament.set(tournament);
      this.divisionsSeparate.set(tournament.divisionsAsSeparateCompetitions);
      const categoryPhases = await Promise.all(
        categories.map(async (category) => ({
          category,
          phases: await this.competitionFormatsService.listPhases(
            organizationId,
            this.tournamentId,
            category.id,
          ),
        })),
      );
      const phases = categoryPhases.flatMap(({ phases: categoryPhaseList }) => categoryPhaseList);
      this.phases.set(phases);
      const phaseScopes = new Map<string, MatchScope>();
      for (const { category, phases: categoryPhaseList } of categoryPhases) {
        for (const phase of categoryPhaseList) {
          const division = category.divisions.find((item) => item.id === phase.divisionId);
          const competitionKey = tournament.divisionsAsSeparateCompetitions
            ? `${category.id}:${phase.divisionId ?? ''}`
            : category.id;
          const scope = {
            competitionKey,
            categoryName: category.name,
            divisionName: division?.name ?? null,
            categoryHasDivisions: category.divisions.length > 0,
          };
          phase.groups.forEach((group) => phaseScopes.set(`group:${group.id}`, scope));
          if (phase.knockoutBracket) phaseScopes.set(`bracket:${phase.knockoutBracket.id}`, scope);
        }
      }
      const matches = (
        await Promise.all(
          phases.map((phase) =>
            this.scheduleService.listMatches(organizationId, this.tournamentId, phase.id),
          ),
        )
      ).flat();
      const matchScopeEntries: [string, MatchScope][] = matches.map((match) => {
        const groupScope = match.groupId ? phaseScopes.get(`group:${match.groupId}`) : undefined;
        const bracketScope = match.knockoutBracketId
          ? phaseScopes.get(`bracket:${match.knockoutBracketId}`)
          : undefined;
        const scope: MatchScope | undefined = groupScope ?? bracketScope;
        return [
          match.id,
          scope ?? {
            competitionKey: 'unknown',
            categoryName: '',
            divisionName: null,
            categoryHasDivisions: false,
          },
        ];
      });
      this.matchScopes.set(new Map<string, MatchScope>(matchScopeEntries));
      this.matches.set(matches);
      void this.loadShootoutRules(organizationId, phases);
      this.drafts.set(new Map());
      this.setsDrafts.set(new Map());
    } catch {
      this.errorMessage.set('admin.live.errors.load');
    } finally {
      this.loading.set(false);
    }
  }

  private async loadShootoutRules(
    organizationId: string,
    phases: CompetitionPhase[],
  ): Promise<void> {
    const groupIds = phases
      .filter((phase) => phase.type === 'GROUP_STAGE' && !phase.isSeedPhase)
      .flatMap((phase) => phase.groups.map((group) => group.id));
    try {
      const rules = await Promise.all(
        groupIds.map((groupId) =>
          this.competitionFormatsService.getStandingRule(
            organizationId,
            this.tournamentId,
            groupId,
          ),
        ),
      );
      this.shootoutGroupIds.set(
        new Set(groupIds.filter((_, index) => rules[index].penaltyShootoutEnabled)),
      );
    } catch {
      // Without the rules, only knockout draws ask for a shootout.
    }
  }

  /** A draw that a shootout must settle: always in a knockout match, in a pool when its rule says so. */
  protected needsShootout(match: Match): boolean {
    if (this.isSetsFormat()) {
      return false;
    }
    const score = this.scoreOf(match);
    return (
      score.home === score.away &&
      (!!match.knockoutBracketId || (!!match.groupId && this.shootoutGroupIds().has(match.groupId)))
    );
  }

  /** Validates this match alone (the rest of the rotation may still be playing). */
  protected async validateMatch(match: Match): Promise<void> {
    const opened = this.openedStart();
    await this.save({ startTime: match.timeSlot?.startTime ?? '', matches: [match] }, true);
    this.openedStart.set(opened);
  }

  protected toggleForfeit(match: Match): void {
    this.forfeitOpenId.set(this.forfeitOpenId() === match.id ? null : match.id);
  }

  protected async declareForfeit(match: Match, teamId: string | undefined): Promise<void> {
    await this.runMatchAction(async (organizationId) => {
      if (teamId) {
        await this.scoresService.declareForfeit(
          organizationId,
          this.tournamentId,
          match.id,
          teamId,
        );
      }
    });
  }

  protected async undoForfeit(match: Match): Promise<void> {
    await this.runMatchAction((organizationId) =>
      this.scoresService.undoForfeit(organizationId, this.tournamentId, match.id),
    );
  }

  protected async clearScore(match: Match): Promise<void> {
    await this.runMatchAction((organizationId) =>
      this.scoresService.clearScore(organizationId, this.tournamentId, match.id),
    );
  }

  /** One match changed outside "Valider la série": reload, keep the rotation open. */
  private async runMatchAction(
    action: (organizationId: string) => Promise<unknown>,
  ): Promise<void> {
    const organizationId = this.authService.organizations()[0]?.id;
    if (!organizationId || this.saving()) {
      return;
    }
    this.saving.set(true);
    this.apiError.set(null);
    this.errorMessage.set(null);
    try {
      await action(organizationId);
      this.forfeitOpenId.set(null);
      await this.load();
    } catch (error) {
      const message =
        error instanceof HttpErrorResponse
          ? (error.error as { message?: unknown } | null)?.message
          : null;
      if (typeof message === 'string') {
        this.apiError.set(message);
      } else {
        this.errorMessage.set('admin.live.errors.save');
      }
    } finally {
      this.saving.set(false);
    }
  }

  protected isDone(rotation: Rotation): boolean {
    return rotation.matches.every((match) => FINISHED.has(match.status));
  }

  /** Matches whose teams are both known -- a final waiting on "1er Poule A" can't be scored yet. */
  protected isPlayable(match: Match): boolean {
    return (
      !!match.homeTeam && !!match.awayTeam && match.status !== 'FORFEITED' && !this.isLocked(match)
    );
  }

  /** A pool match whose phase has its scores validated is read-only until the phase is reopened. */
  protected isLocked(match: Match): boolean {
    return (
      !!match.groupId &&
      this.phases().some(
        (phase) =>
          !!phase.scoresValidatedAt && phase.groups.some((group) => group.id === match.groupId),
      )
    );
  }

  /** One "validate the pool scores" block per pool phase that feeds a knockout phase. */
  protected readonly poolBlocks = computed(() =>
    this.phases()
      .filter((phase) => phase.type === 'GROUP_STAGE' && phase.feedsKnockout && !phase.isSeedPhase)
      .map((phase) => {
        const groupIds = new Set(phase.groups.map((group) => group.id));
        const poolMatches = this.matches().filter(
          (match) => match.groupId && groupIds.has(match.groupId),
        );
        // Right after the last rotation that plays this phase's pools, so the
        // button sits between the pools and the matches that follow them.
        const rotations = this.rotations();
        let afterRotation = rotations.length - 1;
        for (let index = rotations.length - 1; index >= 0; index--) {
          if (
            rotations[index].matches.some((match) => match.groupId && groupIds.has(match.groupId))
          ) {
            afterRotation = index;
            break;
          }
        }
        return {
          phaseId: phase.id,
          name: phase.name,
          afterRotation,
          validated: !!phase.scoresValidatedAt,
          finished: poolMatches.filter(
            (match) =>
              match.status === 'COMPLETED' ||
              match.status === 'FORFEITED' ||
              match.status === 'CANCELLED',
          ).length,
          total: poolMatches.length,
        };
      })
      .filter((block) => block.total > 0),
  );

  protected blocksAfter(rotationIndex: number) {
    return this.poolBlocks().filter((block) => block.afterRotation === rotationIndex);
  }

  /** Error from validating/reopening the pools, shown inside the block itself. */
  protected readonly poolError = signal<string | null>(null);
  private readonly poolErrorSnackbar = showErrorsInSnackbar(this.poolError, { translate: false });

  protected async validatePool(phaseId: string): Promise<void> {
    const organizationId = this.authService.organizations()[0]?.id;
    if (!organizationId) {
      return;
    }
    this.poolError.set(null);
    this.errorMessage.set(null);
    try {
      await this.scoresService.validatePoolScores(organizationId, this.tournamentId, phaseId);
      await this.load();
    } catch (error) {
      this.showPoolError(error, 'admin.scores.pools.validateError');
    }
  }

  protected async reopenPool(phaseId: string): Promise<void> {
    const organizationId = this.authService.organizations()[0]?.id;
    if (!organizationId) {
      return;
    }
    this.poolError.set(null);
    this.errorMessage.set(null);
    try {
      try {
        await this.scoresService.reopenPoolScores(
          organizationId,
          this.tournamentId,
          phaseId,
          false,
        );
      } catch (error) {
        // Scores already entered in the final phases would no longer match
        // the right teams: ask before wiping them.
        const body = error instanceof HttpErrorResponse ? (error.error as PoolErrorBody) : null;
        if (error instanceof HttpErrorResponse && body?.code === 'KNOCKOUT_PROGRESS_EXISTS') {
          if (!window.confirm(body.message ?? '')) {
            return;
          }
          await this.scoresService.reopenPoolScores(
            organizationId,
            this.tournamentId,
            phaseId,
            true,
          );
        } else {
          throw error;
        }
      }
      await this.load();
    } catch (error) {
      this.showPoolError(error, 'admin.scores.pools.reopenError');
    }
  }

  private showPoolError(error: unknown, fallback: string): void {
    const message =
      error instanceof HttpErrorResponse && error.status === 409
        ? (error.error as PoolErrorBody).message
        : null;
    if (message) {
      this.poolError.set(message);
    } else {
      this.errorMessage.set(fallback);
    }
  }

  protected toggle(rotation: Rotation): void {
    this.openedStart.set(this.openStart() === rotation.key ? '' : rotation.key);
  }

  protected scopeLabel(rotation: Rotation): string {
    const scope = this.matchScopes().get(rotation.matches[0]?.id);
    if (!scope) return '';
    if (!this.divisionsSeparate()) return scope.categoryName;
    if (scope.divisionName) {
      return this.transloco.translate(
        'admin.live.scope',
        {
          category: scope.categoryName,
          division: scope.divisionName,
        },
        this.languageService.language(),
      );
    }
    return scope.categoryHasDivisions
      ? this.transloco.translate(
          'admin.live.scopeUnassigned',
          { category: scope.categoryName },
          this.languageService.language(),
        )
      : scope.categoryName;
  }

  protected scoreOf(match: Match): DraftScore {
    return (
      this.drafts().get(match.id) ?? {
        home: match.score?.homeScore ?? 0,
        away: match.score?.awayScore ?? 0,
        homePenalty: match.score?.homePenaltyScore ?? 0,
        awayPenalty: match.score?.awayPenaltyScore ?? 0,
      }
    );
  }

  protected setsToWinFor(match: Match): number {
    const phase = this.phases().find((candidate) =>
      match.knockoutBracketId
        ? candidate.knockoutBracket?.id === match.knockoutBracketId
        : candidate.groups.some((group) => group.id === match.groupId),
    );
    return phase?.setsToWin ?? this.tournament()?.defaultSetsToWin ?? 2;
  }

  protected setsDraftFor(match: Match): SetDraft[] {
    const draft = this.setsDrafts().get(match.id);
    if (draft) {
      return draft;
    }
    return (match.score?.sets ?? []).map((set) => ({
      home: String(set.home),
      away: String(set.away),
    }));
  }

  protected onSetsChange(match: Match, sets: SetDraft[]): void {
    this.setsDrafts.update((drafts) => new Map(drafts).set(match.id, sets));
  }

  /** Complete rows only: a half-typed set is left out rather than sent. */
  private setsPayload(match: Match): { home: number; away: number }[] {
    return this.setsDraftFor(match)
      .filter((set) => set.home !== '' && set.away !== '')
      .map((set) => ({ home: Number(set.home), away: Number(set.away) }));
  }

  protected bump(match: Match, side: keyof DraftScore, delta: number): void {
    const current = this.scoreOf(match);
    const next = { ...current, [side]: Math.max(0, current[side] + delta) };
    this.drafts.update((drafts) => new Map(drafts).set(match.id, next));
  }

  protected async save(
    rotation: Pick<Rotation, 'startTime' | 'matches'>,
    validate: boolean,
  ): Promise<void> {
    const organizationId = this.authService.organizations()[0]?.id;
    const playable = rotation.matches.filter((match) => this.isPlayable(match));
    if (!organizationId || playable.length === 0) {
      return;
    }
    this.saving.set(true);
    this.apiError.set(null);
    this.errorMessage.set(null);
    try {
      await this.scoresService.upsertScores(
        organizationId,
        this.tournamentId,
        playable.map((match) => {
          if (this.isSetsFormat()) {
            const sets = this.setsPayload(match);
            return {
              matchId: match.id,
              homeScore: sets.filter((set) => set.home > set.away).length,
              awayScore: sets.filter((set) => set.away > set.home).length,
              sets,
            };
          }
          const score = this.scoreOf(match);
          return {
            matchId: match.id,
            homeScore: score.home,
            awayScore: score.away,
            ...(this.needsShootout(match) && {
              homePenaltyScore: score.homePenalty,
              awayPenaltyScore: score.awayPenalty,
            }),
          };
        }),
        validate,
      );
      if (validate) {
        // Move on to the next rotation by itself.
        this.openedStart.set(null);
      }
      await this.load();
    } catch (error) {
      const message =
        error instanceof HttpErrorResponse
          ? (error.error as { message?: unknown } | null)?.message
          : null;
      if (typeof message === 'string') {
        this.apiError.set(message);
      } else {
        this.errorMessage.set('admin.live.errors.save');
      }
    } finally {
      this.saving.set(false);
    }
  }

  /** "2-0 · 1-1" -- a finished rotation's results, shown on its collapsed header. */
  protected resultsOf(rotation: Rotation): string {
    return rotation.matches
      .map((match) => (match.score ? `${match.score.homeScore}-${match.score.awayScore}` : '–'))
      .join(' · ');
  }

  protected formatClock(time: string): string {
    return new Date(time).toLocaleTimeString(this.languageService.language(), {
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  protected teamName(team: Match['homeTeam'], sourceLabel: string | null): string {
    return team?.name ?? sourceLabel ?? '?';
  }
}
