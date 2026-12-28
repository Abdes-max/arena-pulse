import { DecimalPipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { AssetUrlService } from 'api-client';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Badge, BracketMatch, Button, Select, SelectOption } from 'design-system';
import { LanguageService } from 'design-tokens';
import { AuthService } from '../../core/auth.service';
import {
  CompetitionFormatsService,
  CrossGroupUnresolvedTie,
} from '../../core/competition-formats.service';
import { Category, CompetitionPhase, Match, Qualification, Standings } from '../../core/models';
import { StandingsService } from '../../core/standings.service';
import { TournamentsService } from '../../core/tournaments.service';
import { PrerequisitesDialog } from '../../shared/prerequisites-dialog/prerequisites-dialog';
import {
  BracketView,
  buildBracketView,
  computeFinalRanking,
  qualificationTierColor,
  QualificationTierColor,
  RoundLabelLang,
  setUnitForSport,
  CompetitionScope,
  buildCompetitionScopes,
} from 'shared-models';
import { showErrorsInSnackbar } from '../../../core/error-snackbar';
import { TeamsService } from '../../core/teams.service';

interface QualificationTier {
  label: string;
  color: string;
  soft: string;
}

interface GroupStandings {
  groupId: string;
  groupName: string;
  standings: Standings;
  qualifications: Qualification[];
}

@Component({
  selector: 'app-standings-page',
  imports: [Badge, BracketMatch, Button, DecimalPipe, PrerequisitesDialog, Select, TranslocoPipe],
  templateUrl: './standings.page.html',
  styleUrl: './standings.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StandingsPage {
  private scopeGeneration = 0;
  private phaseSelectionGeneration = 0;
  private standingsGeneration = 0;
  private tiesGeneration = 0;
  private readonly route = inject(ActivatedRoute);
  private readonly authService = inject(AuthService);
  private readonly tournamentsService = inject(TournamentsService);
  private readonly teamsService = inject(TeamsService);
  private readonly competitionFormatsService = inject(CompetitionFormatsService);
  private readonly standingsService = inject(StandingsService);
  private readonly assetUrl = inject(AssetUrlService);
  private readonly languageService = inject(LanguageService);
  // Sets sports: the table counts sets won/lost and the games/points
  // difference instead of goals.
  protected readonly isSets = signal(false);
  private readonly sportName = signal('');
  protected readonly gameDiffKey = computed(() =>
    setUnitForSport(this.sportName()) === 'points' ? 'pointDiff' : 'gameDiff',
  );

  private readonly transloco = inject(TranslocoService);

  protected readonly organization = computed(() => this.authService.organizations()[0] ?? null);
  protected readonly tournamentId = this.route.snapshot.paramMap.get('tournamentId')!;

  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);
  // Anomalies show in the red snackbar, not inline (see showErrorsInSnackbar).
  private readonly errorSnackbar = showErrorsInSnackbar(this.errorMessage);

  protected readonly categories = signal<Category[]>([]);
  protected readonly scopes = signal<CompetitionScope[]>([]);
  protected readonly selectedDivisionId = signal<string | null>(null);
  protected readonly divisionsSeparated = signal(false);
  protected readonly selectedCategoryId = signal('');
  protected readonly phases = signal<CompetitionPhase[]>([]);
  // '', a phase id, or the synthetic 'final' pseudo-phase (see phaseOptions).
  protected readonly selectedPhaseId = signal('');
  protected readonly groupStandingsByPhase = signal<Map<string, GroupStandings[]>>(new Map());
  protected readonly groupStandings = computed(
    () => this.groupStandingsByPhase().get(this.selectedPhaseId()) ?? [],
  );
  // Ties are only settled once the pool is over -- every match played and,
  // for a pool feeding a knockout phase, its scores validated in the Scores
  // tab ("Valider les scores des phases de poules"): until then the order
  // can still change, so asking who goes ahead would be premature.
  protected readonly tiesAwaitValidation = computed(() => {
    const phase = this.phases().find((p) => p.id === this.selectedPhaseId());
    return !!phase?.feedsKnockout && !phase.scoresValidatedAt;
  });
  protected readonly crossGroupTiesOpen = computed(
    () =>
      !this.tiesAwaitValidation() &&
      this.groupStandings().length > 0 &&
      this.groupStandings().every((group) => group.standings.isComplete),
  );

  protected canBreakTies(group: { standings: { isComplete: boolean } }): boolean {
    return group.standings.isComplete && !this.tiesAwaitValidation();
  }
  // Cross-group (inter-poule) ties -- distinct from a pool's own
  // group.standings.unresolvedTies, since these involve candidates from
  // several pools at once (e.g. "best 3rd place") rather than one pool's
  // own row order.
  protected readonly crossGroupTies = signal<CrossGroupUnresolvedTie[]>([]);

  // Raw fetched bracket data, kept separate from its presentation --
  // bracketByPhase/finalRanking below are *computed* from this plus the
  // active language, so a language switch re-labels an already-loaded
  // bracket/ranking locally (buildBracketView/computeFinalRanking are pure
  // formatting, no network call) instead of re-fetching just for new round
  // names. Mirrors the public standings page's own equivalent state.
  private readonly bracketRawByPhase = signal<
    Map<string, { matches: Match[]; totalRounds: number }>
  >(new Map());
  private readonly finalRankingRaw = signal<{ phase: CompetitionPhase; matches: Match[] }[]>([]);

  protected readonly bracketByPhase = computed(() => {
    const lang = this.languageService.language() as RoundLabelLang;
    const map = new Map<string, BracketView>();
    for (const [phaseId, raw] of this.bracketRawByPhase()) {
      map.set(phaseId, buildBracketView(raw.matches, raw.totalRounds, lang));
    }
    return map;
  });

  protected readonly finalRanking = computed(() =>
    computeFinalRanking(this.finalRankingRaw(), this.languageService.language() as RoundLabelLang),
  );

  protected readonly podium = computed(() => {
    const ranking = this.finalRanking();
    if (ranking.length < 3) {
      return null;
    }
    const [first, second, third] = ranking;
    return { first, second, third };
  });

  protected readonly finalRankingRest = computed(() => {
    const ranking = this.finalRanking();
    return this.podium() ? ranking.slice(3) : ranking;
  });

  protected readonly groupStagePhases = computed(() =>
    this.phases().filter((phase) => phase.type === 'GROUP_STAGE' && !phase.isSeedPhase),
  );

  // Every KNOCKOUT phase whose bracket has actually been created -- a
  // KNOCKOUT phase added on Structure but not yet given a bracket has
  // nothing to show here (mirrors the public standings page's own
  // knockoutPhases, which feeds the same "Tableau final" tab).
  protected readonly knockoutPhases = computed(() =>
    this.phases().filter((phase) => phase.type === 'KNOCKOUT' && phase.knockoutBracket),
  );

  // Distinguishes "no phase configured yet" (organizer still needs to visit
  // Structure) from "this category is a valid KNOCKOUT_ONLY structure" (no
  // real pool phase by design) -- the two need different empty-state copy.
  protected readonly isKnockoutOnly = computed(
    () => this.phases().length > 0 && this.groupStagePhases().length === 0,
  );

  // Every KNOCKOUT phase in this category, in tournament order -- used to
  // color-code and label the "Qualifié" badge once a pool's teams can be
  // routed to more than one tier (e.g. 1-2 -> LDC, 3-4 -> EP, 5 -> CF).
  // Doesn't require the bracket to already be generated (unlike knockoutPhases
  // above), since a QualificationRule can target a phase before its bracket
  // exists.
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

  protected readonly scopeOptions = computed<SelectOption[]>(() => {
    const categoryById = new Map(this.categories().map((category) => [category.id, category]));
    return this.scopes().map((scope) => {
      const category = categoryById.get(scope.categoryId)!;
      const division = category.divisions.find((item) => item.id === scope.divisionId);
      const label = division
        ? `${category.name} – ${division.name}`
        : category.divisions.length > 0 && this.divisionsSeparated()
          ? `${category.name} – ${this.transloco.translate(
              'admin.structure.noDivision',
              {},
              this.languageService.language(),
            )}`
          : category.name;
      return { value: scope.key, label };
    });
  });
  protected readonly selectedScopeKey = computed(
    () => `${this.selectedCategoryId()}|${this.selectedDivisionId() ?? 'none'}`,
  );
  // Every selectable "view" for this category: each pool phase, each
  // knockout tier, and -- once there's at least one knockout tier -- a
  // synthetic 'final' entry for the podium/final-ranking view. Matches the
  // public standings page's own tabs computed 1:1.
  protected readonly phaseOptions = computed<SelectOption[]>(() => [
    ...this.groupStagePhases().map((phase) => ({ value: phase.id, label: phase.name })),
    ...this.knockoutPhases().map((phase) => ({ value: phase.id, label: phase.name })),
    ...(this.knockoutPhases().length > 0
      ? [
          {
            value: 'final',
            label: this.transloco.translate(
              'admin.standings.finalRankingTab',
              {},
              this.languageService.language(),
            ),
          },
        ]
      : []),
  ]);

  protected readonly selectedPhaseType = computed<'GROUP_STAGE' | 'KNOCKOUT' | 'final' | null>(
    () => {
      if (this.selectedPhaseId() === 'final') {
        return 'final';
      }
      return this.phases().find((phase) => phase.id === this.selectedPhaseId())?.type ?? null;
    },
  );

  /** « Avant de continuer »: categories, fields or teams missing -- filled in right here. */
  protected readonly prerequisitesOpen = signal(false);

  protected onPrerequisitesClosed(saved: boolean): void {
    this.prerequisitesOpen.set(false);
    if (saved) {
      void this.loadCategories();
    }
  }

  protected onPrerequisitesCompleted(): void {
    this.prerequisitesOpen.set(false);
    void this.loadCategories();
  }

  constructor() {
    void this.loadCategories();
    void this.loadSport();
  }

  private async loadSport(): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    try {
      const tournament = await this.tournamentsService.getTournament(
        organizationId,
        this.tournamentId,
      );
      this.isSets.set(tournament.scoreFormat === 'SETS');
      this.sportName.set(tournament.sportName);
    } catch {
      // Falls back to the goals columns.
    }
  }

  private async loadCategories(): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    try {
      const [categories, tournament, teams] = await Promise.all([
        this.tournamentsService.listCategories(organizationId, this.tournamentId),
        this.tournamentsService.getTournament(organizationId, this.tournamentId),
        this.teamsService.listTeams(organizationId, this.tournamentId),
      ]);
      this.divisionsSeparated.set(tournament.divisionsAsSeparateCompetitions ?? false);
      const categoriesWithUnassignedTeams = new Set(
        categories
          .filter((category) =>
            teams.some((team) => team.categoryId === category.id && !team.divisionId),
          )
          .map((category) => category.id),
      );
      const scopes = buildCompetitionScopes(
        categories,
        this.divisionsSeparated(),
        categoriesWithUnassignedTeams,
      );
      this.scopes.set(scopes);
      this.categories.set(categories);
      if (scopes.length > 0) {
        this.setScope(scopes[0]);
        await this.loadPhases();
      }
    } catch {
      this.errorMessage.set('admin.standings.errors.loadCategories');
    } finally {
      this.loading.set(false);
    }
  }

  protected async onCategoryChange(scopeKey: string): Promise<void> {
    const scope = this.scopes().find((item) => item.key === scopeKey);
    if (!scope) return;
    this.setScope(scope);
    await this.loadPhases();
  }

  private setScope(scope: CompetitionScope): void {
    this.selectedCategoryId.set(scope.categoryId);
    this.selectedDivisionId.set(scope.divisionId);
  }

  private isCurrentScope(generation: number, scopeKey: string): boolean {
    return this.scopeGeneration === generation && this.selectedScopeKey() === scopeKey;
  }

  private async loadPhases(): Promise<void> {
    const generation = ++this.scopeGeneration;
    const phaseSelectionGeneration = ++this.phaseSelectionGeneration;
    const scopeKey = this.selectedScopeKey();
    const organizationId = this.organization()?.id;
    const categoryId = this.selectedCategoryId();
    if (!organizationId || !categoryId) {
      return;
    }
    this.selectedPhaseId.set('');
    this.phases.set([]);
    this.groupStandingsByPhase.set(new Map());
    this.bracketRawByPhase.set(new Map());
    this.finalRankingRaw.set([]);
    this.crossGroupTies.set([]);
    try {
      const phases = await this.competitionFormatsService.listPhases(
        organizationId,
        this.tournamentId,
        categoryId,
        this.divisionsSeparated() ? this.selectedDivisionId() : undefined,
      );
      if (!this.isCurrentScope(generation, scopeKey)) return;
      this.phases.set(phases);

      const groupStandingsByPhase = new Map<string, GroupStandings[]>();
      for (const phase of phases.filter((p) => p.type === 'GROUP_STAGE' && !p.isSeedPhase)) {
        const perGroup = await Promise.all(
          phase.groups.map(async (group) => ({
            groupId: group.id,
            groupName: group.name,
            standings: await this.standingsService.getStandings(
              organizationId,
              this.tournamentId,
              group.id,
            ),
            qualifications: await this.standingsService.getQualifications(
              organizationId,
              this.tournamentId,
              group.id,
            ),
          })),
        );
        if (!this.isCurrentScope(generation, scopeKey)) return;
        groupStandingsByPhase.set(phase.id, perGroup);
      }
      if (!this.isCurrentScope(generation, scopeKey)) return;
      this.groupStandingsByPhase.set(groupStandingsByPhase);

      const bracketRawByPhase = new Map<string, { matches: Match[]; totalRounds: number }>();
      const knockoutPhases = phases.filter((p) => p.type === 'KNOCKOUT' && p.knockoutBracket);
      for (const phase of knockoutPhases) {
        const matches = await this.competitionFormatsService.listBracketMatches(
          organizationId,
          this.tournamentId,
          phase.knockoutBracket!.id,
        );
        if (!this.isCurrentScope(generation, scopeKey)) return;
        const totalRounds = Math.log2(phase.knockoutBracket!.size);
        bracketRawByPhase.set(phase.id, { matches, totalRounds });
      }
      if (!this.isCurrentScope(generation, scopeKey)) return;
      this.bracketRawByPhase.set(bracketRawByPhase);
      // Reuses the matches just fetched above for each tier's bracket rather
      // than fetching them a second time just to feed computeFinalRanking.
      this.finalRankingRaw.set(
        knockoutPhases.map((phase) => ({
          phase,
          matches: bracketRawByPhase.get(phase.id)?.matches ?? [],
        })),
      );

      const firstGroupStage = phases.find(
        (phase) => phase.type === 'GROUP_STAGE' && !phase.isSeedPhase,
      );
      if (this.phaseSelectionGeneration !== phaseSelectionGeneration) return;
      if (firstGroupStage) {
        this.selectedPhaseId.set(firstGroupStage.id);
        await this.loadCrossGroupTies(
          firstGroupStage.id,
          generation,
          phaseSelectionGeneration,
          scopeKey,
        );
      } else {
        const firstOption = this.phaseOptions()[0];
        if (firstOption) {
          this.selectedPhaseId.set(firstOption.value);
        }
      }
    } catch {
      if (this.isCurrentScope(generation, scopeKey)) {
        this.errorMessage.set('admin.standings.errors.loadPhases');
      }
    }
  }

  protected async onPhaseChange(phaseId: string): Promise<void> {
    const phaseSelectionGeneration = ++this.phaseSelectionGeneration;
    this.selectedPhaseId.set(phaseId);
    this.crossGroupTies.set([]);
    const generation = this.scopeGeneration;
    const scopeKey = this.selectedScopeKey();
    const phase = this.phases().find((p) => p.id === phaseId);
    if (phase?.type === 'GROUP_STAGE') {
      await this.loadCrossGroupTies(phaseId, generation, phaseSelectionGeneration, scopeKey);
    } else {
      this.tiesGeneration++;
    }
  }

  private async loadCrossGroupTies(
    phaseId: string,
    scopeGeneration: number,
    phaseSelectionGeneration: number,
    scopeKey: string,
  ): Promise<void> {
    const tiesGeneration = ++this.tiesGeneration;
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    const isCurrentRequest = () =>
      this.isCurrentScope(scopeGeneration, scopeKey) &&
      this.phaseSelectionGeneration === phaseSelectionGeneration &&
      this.selectedPhaseId() === phaseId &&
      this.tiesGeneration === tiesGeneration;
    try {
      const ties = await this.competitionFormatsService.getCrossGroupUnresolvedTies(
        organizationId,
        this.tournamentId,
        phaseId,
      );
      if (!isCurrentRequest()) return;
      this.crossGroupTies.set(ties);
    } catch {
      if (isCurrentRequest()) this.errorMessage.set('admin.standings.errors.loadStandings');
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

  private async loadStandings(): Promise<void> {
    const scopeGeneration = this.scopeGeneration;
    const phaseSelectionGeneration = this.phaseSelectionGeneration;
    const scopeKey = this.selectedScopeKey();
    const standingsGeneration = ++this.standingsGeneration;
    const tiesGeneration = ++this.tiesGeneration;
    const organizationId = this.organization()?.id;
    const phase = this.phases().find((p) => p.id === this.selectedPhaseId());
    if (!organizationId || !phase) {
      return;
    }
    try {
      const [groupStandings, crossGroupTies] = await Promise.all([
        Promise.all(
          phase.groups.map(async (group) => ({
            groupId: group.id,
            groupName: group.name,
            standings: await this.standingsService.getStandings(
              organizationId,
              this.tournamentId,
              group.id,
            ),
            qualifications: await this.standingsService.getQualifications(
              organizationId,
              this.tournamentId,
              group.id,
            ),
          })),
        ),
        this.competitionFormatsService.getCrossGroupUnresolvedTies(
          organizationId,
          this.tournamentId,
          phase.id,
        ),
      ]);
      if (
        !this.isCurrentScope(scopeGeneration, scopeKey) ||
        this.phaseSelectionGeneration !== phaseSelectionGeneration ||
        this.selectedPhaseId() !== phase.id ||
        this.standingsGeneration !== standingsGeneration ||
        this.tiesGeneration !== tiesGeneration
      ) {
        return;
      }
      this.groupStandingsByPhase.update((map) => new Map(map).set(phase.id, groupStandings));
      this.crossGroupTies.set(crossGroupTies);
    } catch {
      if (
        this.isCurrentScope(scopeGeneration, scopeKey) &&
        this.phaseSelectionGeneration === phaseSelectionGeneration &&
        this.selectedPhaseId() === phase.id &&
        this.standingsGeneration === standingsGeneration &&
        this.tiesGeneration === tiesGeneration
      ) {
        this.errorMessage.set('admin.standings.errors.loadStandings');
      }
    }
  }

  protected tieOptions(tie: { teams: { id: string; name: string }[] }): SelectOption[] {
    return [
      {
        value: '',
        label: this.transloco.translate(
          'admin.standings.chooseOption',
          {},
          this.languageService.language(),
        ),
      },
      ...tie.teams.map((team) => ({ value: team.id, label: team.name })),
    ];
  }

  protected async onPoolTieBreakChoice(group: GroupStandings, teamId: string): Promise<void> {
    const scopeGeneration = this.scopeGeneration;
    const phaseSelectionGeneration = this.phaseSelectionGeneration;
    const scopeKey = this.selectedScopeKey();
    const phaseId = this.selectedPhaseId();
    const organizationId = this.organization()?.id;
    if (!organizationId || !teamId) {
      return;
    }
    try {
      await this.standingsService.setTieBreakChoice(
        organizationId,
        this.tournamentId,
        group.groupId,
        teamId,
      );
      if (
        !this.isCurrentScope(scopeGeneration, scopeKey) ||
        this.phaseSelectionGeneration !== phaseSelectionGeneration ||
        this.selectedPhaseId() !== phaseId
      ) {
        return;
      }
      await this.loadStandings();
    } catch {
      if (
        this.isCurrentScope(scopeGeneration, scopeKey) &&
        this.phaseSelectionGeneration === phaseSelectionGeneration &&
        this.selectedPhaseId() === phaseId
      ) {
        this.errorMessage.set('admin.standings.errors.saveTieChoice');
      }
    }
  }

  protected async onPoolTieBreakClear(group: GroupStandings): Promise<void> {
    const scopeGeneration = this.scopeGeneration;
    const phaseSelectionGeneration = this.phaseSelectionGeneration;
    const scopeKey = this.selectedScopeKey();
    const phaseId = this.selectedPhaseId();
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    try {
      await this.standingsService.clearTieBreakChoice(
        organizationId,
        this.tournamentId,
        group.groupId,
      );
      if (
        !this.isCurrentScope(scopeGeneration, scopeKey) ||
        this.phaseSelectionGeneration !== phaseSelectionGeneration ||
        this.selectedPhaseId() !== phaseId
      ) {
        return;
      }
      await this.loadStandings();
    } catch {
      if (
        this.isCurrentScope(scopeGeneration, scopeKey) &&
        this.phaseSelectionGeneration === phaseSelectionGeneration &&
        this.selectedPhaseId() === phaseId
      ) {
        this.errorMessage.set('admin.standings.errors.resetTieChoice');
      }
    }
  }

  protected async onCrossGroupTieBreakChoice(ruleId: string, teamId: string): Promise<void> {
    const scopeGeneration = this.scopeGeneration;
    const phaseSelectionGeneration = this.phaseSelectionGeneration;
    const scopeKey = this.selectedScopeKey();
    const phaseId = this.selectedPhaseId();
    const organizationId = this.organization()?.id;
    if (!organizationId || !teamId) {
      return;
    }
    try {
      await this.competitionFormatsService.setCrossGroupTieBreakChoice(
        organizationId,
        this.tournamentId,
        ruleId,
        teamId,
      );
      if (
        !this.isCurrentScope(scopeGeneration, scopeKey) ||
        this.phaseSelectionGeneration !== phaseSelectionGeneration ||
        this.selectedPhaseId() !== phaseId
      ) {
        return;
      }
      await this.loadStandings();
    } catch {
      if (
        this.isCurrentScope(scopeGeneration, scopeKey) &&
        this.phaseSelectionGeneration === phaseSelectionGeneration &&
        this.selectedPhaseId() === phaseId
      ) {
        this.errorMessage.set('admin.standings.errors.saveTieChoice');
      }
    }
  }

  protected async onCrossGroupTieBreakClear(ruleId: string): Promise<void> {
    const scopeGeneration = this.scopeGeneration;
    const phaseSelectionGeneration = this.phaseSelectionGeneration;
    const scopeKey = this.selectedScopeKey();
    const phaseId = this.selectedPhaseId();
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    try {
      await this.competitionFormatsService.clearCrossGroupTieBreakChoice(
        organizationId,
        this.tournamentId,
        ruleId,
      );
      if (
        !this.isCurrentScope(scopeGeneration, scopeKey) ||
        this.phaseSelectionGeneration !== phaseSelectionGeneration ||
        this.selectedPhaseId() !== phaseId
      ) {
        return;
      }
      await this.loadStandings();
    } catch {
      if (
        this.isCurrentScope(scopeGeneration, scopeKey) &&
        this.phaseSelectionGeneration === phaseSelectionGeneration &&
        this.selectedPhaseId() === phaseId
      ) {
        this.errorMessage.set('admin.standings.errors.resetTieChoice');
      }
    }
  }
}
