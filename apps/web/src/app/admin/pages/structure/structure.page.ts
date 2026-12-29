import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Button, Select, SelectOption, TextField } from 'design-system';
import { LanguageService } from 'design-tokens';
import { AuthService } from '../../core/auth.service';
import {
  BracketFirstRound,
  CompetitionFormatsService,
  CreateStructurePresetPayload,
  StructurePresetFormat,
} from '../../core/competition-formats.service';
import {
  Category,
  CompetitionGroup,
  CompetitionPhase,
  CompetitionPhaseType,
  CrossGroupQualificationRule,
  StandingRule,
  Team,
} from '../../core/models';
import { TeamsService } from '../../core/teams.service';
import { TournamentsService } from '../../core/tournaments.service';
import { PrerequisitesDialog } from '../../shared/prerequisites-dialog/prerequisites-dialog';
import { showErrorsInSnackbar } from '../../../core/error-snackbar';

/**
 * The barème/qualification rules are stored per-group in the API (each
 * CompetitionGroup has its own StandingRule and QualificationRule rows),
 * but the product decision is that they read as one setting per group-stage
 * phase, not repeated per pool. This groups the identical rows created
 * across every pool of a phase into a single displayed entry, while still
 * tracking each pool's underlying row id so a save/delete can fan out to
 * all of them.
 */
interface QualificationRuleGroup {
  key: string;
  fromPosition: number;
  toPosition: number;
  targetPhaseId: string;
  targetPhaseName: string;
  ruleIdsByGroupId: Map<string, string>;
}

@Component({
  selector: 'app-structure-page',
  imports: [Button, PrerequisitesDialog, Select, TextField, TranslocoPipe],
  templateUrl: './structure.page.html',
  styleUrl: './structure.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StructurePage {
  private readonly route = inject(ActivatedRoute);
  private readonly authService = inject(AuthService);
  private readonly tournamentsService = inject(TournamentsService);
  private readonly teamsService = inject(TeamsService);
  private readonly competitionFormatsService = inject(CompetitionFormatsService);
  private readonly languageService = inject(LanguageService);
  private readonly transloco = inject(TranslocoService);

  protected readonly organization = computed(() => this.authService.organizations()[0] ?? null);
  protected readonly tournamentId = this.route.snapshot.paramMap.get('tournamentId')!;

  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);
  // Anomalies show in the red snackbar, not inline (see showErrorsInSnackbar).
  private readonly errorSnackbar = showErrorsInSnackbar(this.errorMessage);

  protected readonly categories = signal<Category[]>([]);
  protected readonly selectedCategoryId = signal('');
  protected readonly selectedDivisionId = signal<string | null>(null);
  protected readonly divisionsSeparated = signal(false);
  protected readonly phases = signal<CompetitionPhase[]>([]);
  protected readonly teams = signal<Team[]>([]);

  protected readonly newPhaseName = signal('');
  protected readonly newPhaseType = signal<CompetitionPhaseType>('GROUP_STAGE');
  protected readonly newPhaseDoubleRoundRobin = signal(false);
  protected readonly phaseNameDrafts = signal<Record<string, string>>({});
  protected readonly savingPhaseName = signal<string | null>(null);
  protected readonly newGroupNameByPhase = signal<Record<string, string>>({});
  protected readonly newBracketFormByPhase = signal<
    Record<string, { name: string; size: string; hasRankingMatch: boolean; fullPlacement: boolean }>
  >({});

  // Add-team form is shown for every pool at once now (not just one
  // "expanded" pool at a time), so the pending team selection is kept per
  // pool -- same Map-per-entity pattern as newGroupNameByPhase above.
  protected readonly newTeamIdToAssignByGroup = signal<Record<string, string>>({});
  /** Phases whose ⚙ settings are unfolded (everything rule-related lives there). */
  private readonly openSettings = signal<Set<string>>(new Set());
  protected readonly shuffling = signal(false);

  // Keyed by phaseId -- one barème / one set of qualification rules per
  // group-stage phase, applied under the hood to every pool it contains.
  protected readonly phaseStandingRule = signal<Map<string, StandingRule>>(new Map());
  protected readonly phaseQualificationRuleGroups = signal<Map<string, QualificationRuleGroup[]>>(
    new Map(),
  );
  protected readonly newQualificationRuleFormByPhase = signal<
    Record<string, { fromPosition: string; toPosition: string; targetPhaseId: string }>
  >({});

  // Keyed by phaseId -- unlike QualificationRule, these are phase-scoped
  // directly server-side (not duplicated per pool), so there's no
  // per-group dedup/fan-out needed here.
  protected readonly phaseCrossGroupRules = signal<Map<string, CrossGroupQualificationRule[]>>(
    new Map(),
  );
  protected readonly newCrossGroupRuleFormByPhase = signal<
    Record<string, { position: string; bestCount: string; targetPhaseId: string }>
  >({});

  protected readonly unassignedTeams = computed(() =>
    this.teams().filter((team) => team.groupId === null),
  );

  // Hides the fictitious pool phase a KNOCKOUT_ONLY structure preset creates
  // to seed its bracket from -- it has no matches, no groups worth managing,
  // nothing an organizer can usefully do with it here. It still exists in
  // `phases()` itself (other logic, e.g. qualification rule resolution,
  // doesn't care), just not rendered.
  protected readonly visiblePhases = computed(() =>
    this.phases().filter((phase) => !phase.isSeedPhase),
  );

  // "Mode Tournoi" -- one-click structure generator, only offered while the
  // category has no phases yet (see structure-presets.service.ts). Sets up
  // phases/pools/brackets/qualification rules only -- no calendar; that's
  // generated separately on the Calendrier page once the organizer is ready.
  protected readonly presetFormat = signal<StructurePresetFormat>('POOLS_AND_KNOCKOUT');
  // Card-style picker (radio circle + name + description per card) -- same
  // visual pattern as apps/mobile's tournament-wizard.page.html
  // .wizard-page__formatcard, replacing the plain ap-tabs this used to be.
  // Each card's own description reuses admin.structure.preset.intro.* --
  // previously shown as a single line below the tabs for only the
  // currently-selected format (presetIntroText, still used for the
  // knockout-only-note-style hint further down), now shown on every card at
  // once so the organizer can compare all three without clicking through.
  protected readonly presetFormatCards = computed(() => {
    const lang = this.languageService.language();
    const t = (key: string) =>
      this.transloco.translate(`admin.structure.preset.format.${key}`, {}, lang);
    const tIntro = (key: string) =>
      this.transloco.translate(`admin.structure.preset.intro.${key}`, {}, lang);
    return (['POOLS_ONLY', 'POOLS_AND_KNOCKOUT', 'KNOCKOUT_ONLY'] as const).map((value) => ({
      value,
      name: t(
        value === 'POOLS_ONLY'
          ? 'poolsOnly'
          : value === 'KNOCKOUT_ONLY'
            ? 'knockoutOnly'
            : 'poolsAndKnockout',
      ),
      desc: tIntro(
        value === 'POOLS_ONLY'
          ? 'poolsOnly'
          : value === 'KNOCKOUT_ONLY'
            ? 'knockoutOnly'
            : 'poolsAndKnockout',
      ),
    }));
  });
  protected readonly presetTeamCount = signal('');
  protected readonly presetPoolCount = signal('');
  // Only used in KNOCKOUT_ONLY -- the single bracket's name (no tier list in
  // that format to borrow a name from). Defaults to "Tableau final" server-
  // side when left blank.
  protected readonly presetKnockoutName = signal('');
  // Only used in KNOCKOUT_ONLY -- POOLS_AND_KNOCKOUT sets this per tier
  // (presetTiers()[i].hasRankingMatch) instead.
  protected readonly presetKnockoutHasRankingMatch = signal(false);
  protected readonly presetKnockoutFullPlacement = signal(false);
  protected readonly presetSubmitting = signal(false);
  protected readonly presetError = signal<string | null>(null);
  private readonly presetErrorSnackbar = showErrorsInSnackbar(this.presetError, {
    translate: false,
  });
  protected readonly presetSuccessMessage = signal<string | null>(null);

  // "Qualifier vers plusieurs compétitions" -- off by default, the pool
  // phase feeds a single knockout tier (today's behaviour). On, the
  // organizer edits a named list of tiers, each claiming the next slice of
  // standing positions (tier 1: 1..q1, tier 2: q1+1..q1+q2, ...).
  protected readonly presetMultiTierEnabled = signal(false);
  protected readonly presetTiers = signal<
    { name: string; qualifiersPerPool: string; hasRankingMatch: boolean; fullPlacement?: boolean }[]
  >([{ name: this.defaultTierName(), qualifiersPerPool: '', hasRankingMatch: false }]);

  // "Inclure les meilleurs classés à une position" -- best-of-position
  // candidates join the first tier's bracket alongside its direct qualifiers.
  protected readonly presetBestOfPositionEnabled = signal(false);
  protected readonly presetBestOfPositionPosition = signal('');
  protected readonly presetBestOfPositionBestCount = signal('');

  protected readonly presetTiersTotalQualifiersPerPool = computed(() =>
    this.presetTiers().reduce((sum, tier) => sum + (Number(tier.qualifiersPerPool) || 0), 0),
  );

  protected readonly presetTierBracketSizes = computed(() => {
    if (this.presetFormat() === 'KNOCKOUT_ONLY') {
      const teamCount = Number(this.presetTeamCount());
      if (!teamCount) {
        return [];
      }
      return [
        {
          name: this.presetKnockoutName().trim() || this.defaultTierName(),
          size: teamCount,
        },
      ];
    }
    if (this.presetFormat() === 'POOLS_ONLY') {
      return [];
    }
    const poolCount = Number(this.presetPoolCount());
    if (!poolCount) {
      return [];
    }
    const bestCount = this.presetBestOfPositionEnabled()
      ? Number(this.presetBestOfPositionBestCount()) || 0
      : 0;
    const lang = this.languageService.language();
    return this.presetTiers().map((tier, index) => ({
      name:
        tier.name.trim() ||
        this.transloco.translate(
          'admin.structure.preset.defaultTierNameIndexed',
          { index: index + 1 },
          lang,
        ),
      size: poolCount * (Number(tier.qualifiersPerPool) || 0) + (index === 0 ? bestCount : 0),
    }));
  });

  // Client-side mirror of structure-presets.service.ts's validation -- lets
  // the organizer fix an impossible combination before submitting, instead
  // of round-tripping to the API to find out. Unlike presetIntroText above,
  // this resolves eagerly (not a Transloco key) since it's already read
  // reactively inside a computed() that depends on languageService.language()
  // via the `t`/`tp` helpers below, so a language switch still re-renders it.
  protected readonly presetValidationError = computed<string | null>(() => {
    const lang = this.languageService.language();
    const t = (key: string, params?: Record<string, unknown>) =>
      this.transloco.translate(`admin.structure.preset.errors.${key}`, params, lang);

    if (this.presetFormat() === 'KNOCKOUT_ONLY') {
      const teamCount = Number(this.presetTeamCount());
      if (!teamCount) {
        return null;
      }
      if (!(teamCount >= 2 && (teamCount & (teamCount - 1)) === 0)) {
        return t('knockoutNotPowerOfTwo', { teamCount });
      }
      if (this.unassignedTeams().length !== teamCount) {
        return t('unassignedMismatch', {
          found: this.unassignedTeams().length,
          expected: teamCount,
        });
      }
      return null;
    }

    const teamCount = Number(this.presetTeamCount());
    const poolCount = Number(this.presetPoolCount());
    if (!teamCount || !poolCount) {
      return null;
    }
    if (poolCount > teamCount) {
      return t('poolsExceedTeams');
    }

    if (this.presetFormat() === 'POOLS_ONLY') {
      if (this.unassignedTeams().length !== teamCount) {
        return t('unassignedMismatch', {
          found: this.unassignedTeams().length,
          expected: teamCount,
        });
      }
      return null;
    }

    const tiers = this.presetTiers();
    if (tiers.some((tier) => !Number(tier.qualifiersPerPool))) {
      return null;
    }
    const smallestPoolSize = Math.floor(teamCount / poolCount);
    const totalDirectQualifiersPerPool = this.presetTiersTotalQualifiersPerPool();
    if (totalDirectQualifiersPerPool > smallestPoolSize) {
      return t('tooManyQualifiersForSmallestPool', {
        teamCount,
        poolCount,
        smallestPoolSize,
        totalQualifiers: totalDirectQualifiersPerPool,
      });
    }

    const bestOfPositionEnabled = this.presetBestOfPositionEnabled();
    const bestPosition = Number(this.presetBestOfPositionPosition());
    const bestCount = Number(this.presetBestOfPositionBestCount());
    if (bestOfPositionEnabled && bestPosition && bestCount) {
      if (bestCount > poolCount) {
        return t('bestOfPositionExceedsPools', { bestCount, bestPosition, poolCount });
      }
      if (bestPosition <= totalDirectQualifiersPerPool) {
        return t('bestOfPositionOverlapsDirect', {
          bestPosition,
          totalQualifiers: totalDirectQualifiersPerPool,
        });
      }
      if (bestPosition > smallestPoolSize) {
        return t('bestOfPositionNotInSmallestPool', { bestPosition, smallestPoolSize });
      }
    }

    for (const [index, tier] of tiers.entries()) {
      const qualifiers = Number(tier.qualifiersPerPool);
      const bracketBestCount = index === 0 && bestOfPositionEnabled ? bestCount || 0 : 0;
      const bracketSize = poolCount * qualifiers + bracketBestCount;
      if (!(bracketSize >= 2 && (bracketSize & (bracketSize - 1)) === 0)) {
        const tierName =
          tier.name.trim() ||
          this.transloco.translate(
            'admin.structure.preset.defaultTierNameIndexed',
            { index: index + 1 },
            lang,
          );
        return bracketBestCount
          ? t('tierBracketNotPowerOfTwoWithBest', {
              tierName,
              poolCount,
              qualifiers,
              bestCount: bracketBestCount,
              bracketSize,
            })
          : t('tierBracketNotPowerOfTwo', { tierName, poolCount, qualifiers, bracketSize });
      }
    }

    if (this.unassignedTeams().length !== teamCount) {
      return t('unassignedMismatch', { found: this.unassignedTeams().length, expected: teamCount });
    }
    return null;
  });

  protected readonly presetCanSubmit = computed(() => {
    if (this.presetValidationError() !== null) {
      return false;
    }
    if (this.presetFormat() === 'KNOCKOUT_ONLY') {
      return Number(this.presetTeamCount()) > 0;
    }
    if (this.presetFormat() === 'POOLS_ONLY') {
      return Number(this.presetTeamCount()) > 0 && Number(this.presetPoolCount()) > 0;
    }
    return (
      Number(this.presetTeamCount()) > 0 &&
      Number(this.presetPoolCount()) > 0 &&
      this.presetTiers().every(
        (tier) => tier.name.trim() !== '' && Number(tier.qualifiersPerPool) > 0,
      ) &&
      (!this.presetBestOfPositionEnabled() ||
        (Number(this.presetBestOfPositionPosition()) > 0 &&
          Number(this.presetBestOfPositionBestCount()) > 0))
    );
  });

  /** Categories that still have teams without a division. */
  private readonly categoriesWithUnassignedTeams = signal<ReadonlySet<string>>(new Set());
  protected readonly categoryOptions = computed<SelectOption[]>(() =>
    this.categories().flatMap((category) =>
      !this.divisionsSeparated()
        ? [{ value: `${category.id}|`, label: category.name }]
        : category.divisions.length === 0
          ? [{ value: `${category.id}|none`, label: category.name }]
          : [
              ...category.divisions.map((division) => ({
                value: `${category.id}|${division.id}`,
                label: `${category.name} – ${division.name}`,
              })),
              // « Sans division » only while some teams have no division.
              ...(this.categoriesWithUnassignedTeams().has(category.id)
                ? [
                    {
                      value: `${category.id}|none`,
                      label: `${category.name} – ${this.transloco.translate('admin.structure.noDivision')}`,
                    },
                  ]
                : []),
            ],
    ),
  );
  protected readonly selectedCategoryOption = computed(
    () =>
      `${this.selectedCategoryId()}|${this.divisionsSeparated() ? (this.selectedDivisionId() ?? 'none') : ''}`,
  );
  protected readonly phaseTypeOptions = computed<SelectOption[]>(() => {
    const lang = this.languageService.language();
    return [
      {
        value: 'GROUP_STAGE',
        label: this.transloco.translate('admin.structure.typeGroupStage', {}, lang),
      },
      {
        value: 'KNOCKOUT',
        label: this.transloco.translate('admin.structure.typeKnockout', {}, lang),
      },
    ];
  });
  protected readonly unassignedTeamOptions = computed<SelectOption[]>(() => [
    {
      value: '',
      label: this.transloco.translate(
        'admin.structure.phase.group.chooseTeamLabel',
        {},
        this.languageService.language(),
      ),
      disabled: true,
    },
    ...this.unassignedTeams().map((team) => ({ value: team.id, label: team.name })),
  ]);

  // Sets sports (padel, tennis, volleyball, badminton): each phase can set
  // how many sets win a match (best of 3 in pools, best of 5 in the final...).
  protected readonly isSets = signal(false);

  /** « Avant de continuer »: categories, fields or teams missing -- filled in right here. */
  protected readonly prerequisitesOpen = signal(true);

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
    // The first-round editor depends on the brackets and on the qualification
    // rules (they define the qualifiers): reload it whenever either changes.
    effect(() => {
      const brackets = this.visiblePhases()
        .map((phase) => phase.knockoutBracket?.id)
        .filter((id): id is string => !!id);
      this.phaseQualificationRuleGroups();
      this.phaseCrossGroupRules();
      untracked(() => void this.loadFirstRounds(brackets));
    });
  }

  /** Round 1 of each bracket, by bracket id. */
  protected readonly firstRounds = signal<Map<string, BracketFirstRound>>(new Map());
  protected readonly pairingError = signal<string | null>(null);
  private readonly pairingErrorSnackbar = showErrorsInSnackbar(this.pairingError, {
    translate: false,
  });

  private async loadFirstRounds(bracketIds: string[]): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId || bracketIds.length === 0) {
      this.firstRounds.set(new Map());
      return;
    }
    try {
      const rounds = await Promise.all(
        bracketIds.map((id) =>
          this.competitionFormatsService.getFirstRound(organizationId, this.tournamentId, id),
        ),
      );
      this.firstRounds.set(new Map(rounds.map((round) => [round.bracketId, round])));
    } catch {
      // Read-only helper: the bracket card falls back to the plain qualifier list.
    }
  }

  /** The pairing editor is usable once the rules define exactly one qualifier per place. */
  protected editableFirstRound(bracketId: string): BracketFirstRound | null {
    const round = this.firstRounds().get(bracketId);
    return round && round.qualifiers.length === round.size ? round : null;
  }

  protected firstRoundMatches(round: BracketFirstRound): { home: number; away: number }[] {
    return Array.from({ length: round.size / 2 }, (_, index) => ({
      home: round.order[index * 2],
      away: round.order[index * 2 + 1],
    }));
  }

  protected qualifierOptions(round: BracketFirstRound): SelectOption[] {
    return round.qualifiers.map((label, index) => ({ value: String(index), label }));
  }

  /** Puts the chosen qualifier at this position; whoever held it takes the freed place. */
  protected async changePairing(
    round: BracketFirstRound,
    position: number,
    value: string,
  ): Promise<void> {
    const chosen = Number(value);
    if (!Number.isInteger(chosen) || round.order[position] === chosen) {
      return;
    }
    const order = [...round.order];
    const previous = order.indexOf(chosen);
    order[previous] = order[position];
    order[position] = chosen;
    await this.saveFirstRound(round.bracketId, order);
  }

  protected async resetPairing(round: BracketFirstRound): Promise<void> {
    await this.saveFirstRound(round.bracketId, null);
  }

  private async saveFirstRound(bracketId: string, order: number[] | null): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    this.pairingError.set(null);
    try {
      const saved = await this.competitionFormatsService.setFirstRound(
        organizationId,
        this.tournamentId,
        bracketId,
        order,
      );
      this.firstRounds.update((rounds) => new Map(rounds).set(bracketId, saved));
    } catch (error) {
      const message =
        error instanceof HttpErrorResponse
          ? (error.error as { message?: unknown } | null)?.message
          : null;
      this.pairingError.set(
        typeof message === 'string'
          ? message
          : this.transloco.translate(
              'admin.structure.board.pairingError',
              {},
              this.languageService.language(),
            ),
      );
    }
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
    } catch {
      // Without it the sets setting just stays hidden.
    }
  }

  /** '' = back to the sport's default. Applies to matches scored from now on. */
  protected async changeSetsToWin(phase: CompetitionPhase, event: Event): Promise<void> {
    const organizationId = this.organization()?.id;
    const raw = (event.target as HTMLSelectElement).value;
    if (!organizationId) {
      return;
    }
    try {
      const updated = await this.competitionFormatsService.updatePhase(
        organizationId,
        this.tournamentId,
        phase.id,
        { setsToWin: raw === '' ? null : Number(raw) },
      );
      this.phases.update((phases) => phases.map((p) => (p.id === phase.id ? updated : p)));
    } catch {
      this.errorMessage.set('admin.structure.errors.toggleSetting');
    }
  }

  protected setPhaseNameDraft(phaseId: string, name: string): void {
    this.phaseNameDrafts.update((drafts) => ({ ...drafts, [phaseId]: name }));
  }

  protected async savePhaseName(phase: CompetitionPhase): Promise<void> {
    const organizationId = this.organization()?.id;
    const name = (this.phaseNameDrafts()[phase.id] ?? phase.name).trim();
    if (!organizationId || !name || name === phase.name || this.savingPhaseName()) {
      return;
    }

    this.savingPhaseName.set(phase.id);
    try {
      const updated = await this.competitionFormatsService.updatePhase(
        organizationId,
        this.tournamentId,
        phase.id,
        { name },
      );
      this.phases.update((phases) =>
        phases.map((current) => (current.id === phase.id ? updated : current)),
      );
      this.phaseNameDrafts.update((drafts) => ({ ...drafts, [phase.id]: updated.name }));
    } catch {
      this.errorMessage.set('admin.structure.errors.renamePhase');
    } finally {
      this.savingPhaseName.set(null);
    }
  }

  /** Localized default tier name -- used both as the initial/reset presetTiers()[0].name and as the fallback in presetTierBracketSizes() below when a tier's own name is left blank. */
  private defaultTierName(): string {
    return this.transloco.translate(
      'admin.structure.preset.defaultTierName',
      {},
      this.languageService.language(),
    );
  }

  /** Pools first, then the phases they feed: the two columns of the board. */
  protected readonly boardColumns = computed(() => [
    {
      type: 'GROUP_STAGE',
      phases: this.visiblePhases().filter((phase) => phase.type === 'GROUP_STAGE'),
    },
    { type: 'KNOCKOUT', phases: this.visiblePhases().filter((phase) => phase.type === 'KNOCKOUT') },
  ]);

  protected settingsOpen(phaseId: string): boolean {
    return this.openSettings().has(phaseId);
  }

  protected toggleSettings(phaseId: string): void {
    this.openSettings.update((open) => {
      const next = new Set(open);
      if (next.has(phaseId)) {
        next.delete(phaseId);
      } else {
        next.add(phaseId);
      }
      return next;
    });
  }

  /** Picking a team in a pool's list places it right away (no extra button). */
  protected async assignPicked(groupId: string, teamId: string): Promise<void> {
    this.onNewTeamIdToAssignChange(groupId, teamId);
    if (teamId) {
      await this.assignTeamToGroup(groupId);
    }
  }

  /** Random draw: every team not placed yet goes to the pool that has the fewest. */
  protected async shuffleUnassigned(phase: CompetitionPhase): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId || phase.groups.length === 0 || this.shuffling()) {
      return;
    }
    const pending = [...this.unassignedTeams()];
    for (let index = pending.length - 1; index > 0; index--) {
      const swap = Math.floor(Math.random() * (index + 1));
      [pending[index], pending[swap]] = [pending[swap], pending[index]];
    }
    this.shuffling.set(true);
    this.errorMessage.set(null);
    try {
      for (const team of pending) {
        const target = [...phase.groups].sort(
          (a, b) => this.teamsForGroup(a.id).length - this.teamsForGroup(b.id).length,
        )[0];
        const updated = await this.teamsService.assignGroup(
          organizationId,
          this.tournamentId,
          team.id,
          target.id,
        );
        this.teams.update((teams) => teams.map((t) => (t.id === updated.id ? updated : t)));
      }
    } catch {
      this.errorMessage.set('admin.structure.errors.assignTeam');
    } finally {
      this.shuffling.set(false);
    }
  }

  /** Who reaches a knockout phase, from the qualification rules: "1er Poule A", "2 meilleurs 3e"… */
  protected qualifierLabelsFor(targetPhaseId: string): string[] {
    const lang = this.languageService.language();
    const t = (key: string, params: Record<string, unknown>) =>
      this.transloco.translate(`admin.structure.board.${key}`, params, lang);
    const ordinalKey = (position: number) =>
      position === 1 ? 'first' : position === 2 ? 'second' : position === 3 ? 'third' : 'nth';
    const direct: { position: number; group: string }[] = [];
    const labels: string[] = [];
    for (const source of this.phases().filter((phase) => phase.type === 'GROUP_STAGE')) {
      for (const rule of this.qualificationRuleGroupsFor(source.id)) {
        if (rule.targetPhaseId !== targetPhaseId) {
          continue;
        }
        for (let position = rule.fromPosition; position <= rule.toPosition; position++) {
          for (const group of source.groups) {
            direct.push({ position, group: group.name });
          }
        }
      }
      for (const rule of this.crossGroupRulesFor(source.id)) {
        if (rule.targetPhaseId === targetPhaseId) {
          labels.push(t('bestOf', { count: rule.bestCount, position: rule.position }));
        }
      }
    }
    direct.sort((a, b) => a.position - b.position || a.group.localeCompare(b.group));
    return [
      ...direct.map((slot) =>
        t(ordinalKey(slot.position), { position: slot.position, group: slot.group }),
      ),
      ...labels,
    ];
  }

  /** The pool's teams in the order they were added (alphabetical where unnumbered). */
  protected teamsForGroup(groupId: string): Team[] {
    return this.teams()
      .filter((team) => team.groupId === groupId)
      .sort(
        (a, b) =>
          (a.groupPosition ?? 0) - (b.groupPosition ?? 0) || a.name.localeCompare(b.name, 'fr'),
      );
  }

  private async loadCategories(): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    try {
      const categories = await this.tournamentsService.listCategories(
        organizationId,
        this.tournamentId,
      );
      const tournament = await this.tournamentsService.getTournament(
        organizationId,
        this.tournamentId,
      );
      this.divisionsSeparated.set(tournament.divisionsAsSeparateCompetitions ?? false);
      const allTeams = await this.teamsService.listTeams(organizationId, this.tournamentId);
      this.categoriesWithUnassignedTeams.set(
        new Set(allTeams.filter((team) => team.divisionId === null).map((team) => team.categoryId)),
      );
      this.categories.set(categories);
      if (categories.length > 0) {
        const first = this.categoryOptions()[0]?.value ?? `${categories[0].id}|`;
        this.setSelection(first);
        await this.loadCategoryData();
      }
    } catch {
      this.errorMessage.set('admin.structure.errors.loadCategories');
    } finally {
      this.loading.set(false);
    }
  }

  protected async onCategoryChange(value: string): Promise<void> {
    this.setSelection(value);
    this.newTeamIdToAssignByGroup.set({});
    this.resetPresetForm();
    await this.loadCategoryData();
  }

  private setSelection(value: string): void {
    const [categoryId, divisionId] = value.split('|');
    this.selectedCategoryId.set(categoryId);
    this.selectedDivisionId.set(divisionId === 'none' ? null : divisionId || null);
  }

  protected async onDivisionsSeparatedChange(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const enabled = input.checked;
    const organizationId = this.organization()?.id;
    if (!organizationId) return;
    try {
      await this.tournamentsService.updateTournament(organizationId, this.tournamentId, {
        divisionsAsSeparateCompetitions: enabled,
      });
      this.divisionsSeparated.set(enabled);
      const first = this.categoryOptions()[0]?.value;
      if (first) this.setSelection(first);
      await this.loadCategoryData();
    } catch (error) {
      input.checked = this.divisionsSeparated();
      this.errorMessage.set(
        error instanceof HttpErrorResponse
          ? 'admin.structure.errors.toggleSetting'
          : 'admin.structure.errors.loadStructure',
      );
    }
  }

  private resetPresetForm(): void {
    this.presetFormat.set('POOLS_AND_KNOCKOUT');
    this.presetTeamCount.set('');
    this.presetPoolCount.set('');
    this.presetKnockoutName.set('');
    this.presetKnockoutHasRankingMatch.set(false);
    this.presetKnockoutFullPlacement.set(false);
    this.presetMultiTierEnabled.set(false);
    this.presetTiers.set([
      { name: this.defaultTierName(), qualifiersPerPool: '', hasRankingMatch: false },
    ]);
    this.presetBestOfPositionEnabled.set(false);
    this.presetBestOfPositionPosition.set('');
    this.presetBestOfPositionBestCount.set('');
    this.presetError.set(null);
    this.presetSuccessMessage.set(null);
  }

  private async loadCategoryData(): Promise<void> {
    const organizationId = this.organization()?.id;
    const categoryId = this.selectedCategoryId();
    if (!organizationId || !categoryId) {
      return;
    }
    try {
      const phases = await this.competitionFormatsService.listPhases(
        organizationId,
        this.tournamentId,
        categoryId,
        this.divisionsSeparated() ? this.selectedDivisionId() : undefined,
      );
      this.phases.set(phases);
      this.teams.set(
        await this.teamsService.listTeams(
          organizationId,
          this.tournamentId,
          categoryId,
          this.divisionsSeparated() ? this.selectedDivisionId() : undefined,
        ),
      );
      // Default "Mode Tournoi" to however many teams are actually sitting
      // unassigned right now -- typing a number and getting "0 équipe(s)
      // trouvée(s)" back is a confusing way to discover this generator
      // distributes existing teams rather than creating new ones.
      if (!this.presetTeamCount()) {
        const unassignedCount = this.unassignedTeams().length;
        if (unassignedCount > 0) {
          this.presetTeamCount.set(String(unassignedCount));
        }
      }
      await this.loadPhaseRules(phases);
    } catch {
      this.errorMessage.set('admin.structure.errors.loadStructure');
    }
  }

  /** Loads the phase-level barème/qualification rules, represented by (and kept in sync across) every pool of each group-stage phase. */
  private async loadPhaseRules(phases: CompetitionPhase[]): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    const groupStagePhases = phases.filter(
      (phase) => phase.type === 'GROUP_STAGE' && phase.groups.length > 0,
    );

    const standingEntries = await Promise.all(
      groupStagePhases.map(
        async (phase) =>
          [
            phase.id,
            await this.competitionFormatsService.getStandingRule(
              organizationId,
              this.tournamentId,
              phase.groups[0].id,
            ),
          ] as const,
      ),
    );
    this.phaseStandingRule.set(new Map(standingEntries));

    const qualificationEntries = await Promise.all(
      groupStagePhases.map(async (phase) => {
        const perGroupRules = await Promise.all(
          phase.groups.map(
            async (group) =>
              [
                group.id,
                await this.competitionFormatsService.listQualificationRules(
                  organizationId,
                  this.tournamentId,
                  group.id,
                ),
              ] as const,
          ),
        );
        const dedup = new Map<string, QualificationRuleGroup>();
        for (const [groupId, rules] of perGroupRules) {
          for (const rule of rules) {
            const key = `${rule.fromPosition}-${rule.toPosition}-${rule.targetPhaseId}`;
            const existing = dedup.get(key);
            if (existing) {
              existing.ruleIdsByGroupId.set(groupId, rule.id);
            } else {
              dedup.set(key, {
                key,
                fromPosition: rule.fromPosition,
                toPosition: rule.toPosition,
                targetPhaseId: rule.targetPhaseId,
                targetPhaseName: rule.targetPhaseName,
                ruleIdsByGroupId: new Map([[groupId, rule.id]]),
              });
            }
          }
        }
        return [phase.id, [...dedup.values()]] as [string, QualificationRuleGroup[]];
      }),
    );
    this.phaseQualificationRuleGroups.set(new Map(qualificationEntries));

    const crossGroupEntries = await Promise.all(
      groupStagePhases.map(
        async (phase) =>
          [
            phase.id,
            await this.competitionFormatsService.listCrossGroupQualificationRules(
              organizationId,
              this.tournamentId,
              phase.id,
            ),
          ] as const,
      ),
    );
    this.phaseCrossGroupRules.set(new Map(crossGroupEntries));
  }

  protected onNewPhaseNameChange(value: string): void {
    this.newPhaseName.set(value);
  }

  protected onNewPhaseTypeChange(type: string): void {
    this.newPhaseType.set(type as CompetitionPhaseType);
  }

  protected onNewPhaseDoubleRoundRobinChange(event: Event): void {
    this.newPhaseDoubleRoundRobin.set((event.target as HTMLInputElement).checked);
  }

  protected async addPhase(): Promise<void> {
    const organizationId = this.organization()?.id;
    const categoryId = this.selectedCategoryId();
    const name = this.newPhaseName().trim();
    if (!organizationId || !categoryId || !name) {
      return;
    }
    try {
      const phase = await this.competitionFormatsService.createPhase(
        organizationId,
        this.tournamentId,
        categoryId,
        {
          name,
          type: this.newPhaseType(),
          ...(this.divisionsSeparated() && { divisionId: this.selectedDivisionId() }),
          doubleRoundRobin:
            this.newPhaseType() === 'GROUP_STAGE' ? this.newPhaseDoubleRoundRobin() : undefined,
        },
      );
      this.phases.update((phases) => [...phases, phase]);
      this.newPhaseName.set('');
      this.newPhaseDoubleRoundRobin.set(false);
    } catch {
      this.errorMessage.set('admin.structure.errors.addPhase');
    }
  }

  /** Toggling this after matches already exist has no retroactive effect -- ScheduleGenerationService reads it fresh on the next "clean" generation. */
  protected async toggleDoubleRoundRobin(phase: CompetitionPhase, event: Event): Promise<void> {
    const organizationId = this.organization()?.id;
    const doubleRoundRobin = (event.target as HTMLInputElement).checked;
    if (!organizationId) {
      return;
    }
    try {
      const updated = await this.competitionFormatsService.updatePhase(
        organizationId,
        this.tournamentId,
        phase.id,
        { doubleRoundRobin },
      );
      this.phases.update((phases) => phases.map((p) => (p.id === phase.id ? updated : p)));
    } catch {
      this.errorMessage.set('admin.structure.errors.toggleSetting');
    }
  }

  // Deleting a phase takes every group, match and result under it with it
  // -- irreversible, so a click on "Supprimer la phase" only *arms* the
  // action; a second, explicit "Confirmer la suppression" click is what
  // actually deletes it (see the template's __confirm-inline). This used to
  // be a bare one-click ghost button with no confirmation at all, which is
  // how an organizer trying to "reset and start over" after adding a team
  // could wipe an entire published tournament's structure by accident; a
  // first fix required typing SUPPRIMER (team-list.page.ts's own team
  // deletion still does), but that was reported as more friction than an
  // organizer wants for "just" a phase -- a second click is enough here.
  protected readonly confirmingRemovePhaseId = signal<string | null>(null);
  protected readonly removingPhaseId = signal<string | null>(null);

  protected requestRemovePhase(phase: CompetitionPhase): void {
    this.confirmingRemovePhaseId.set(phase.id);
  }

  protected cancelRemovePhase(): void {
    this.confirmingRemovePhaseId.set(null);
  }

  protected async confirmRemovePhase(phase: CompetitionPhase): Promise<void> {
    this.removingPhaseId.set(phase.id);
    try {
      await this.removePhase(phase);
      this.confirmingRemovePhaseId.set(null);
    } finally {
      this.removingPhaseId.set(null);
    }
  }

  private async removePhase(phase: CompetitionPhase): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    try {
      await this.competitionFormatsService.deletePhase(organizationId, this.tournamentId, phase.id);
      let remaining = this.phases().filter((p) => p.id !== phase.id);

      // Deleting the last *visible* phase of a KNOCKOUT_ONLY preset (the
      // bracket itself) leaves only its fictitious seed phase behind --
      // hidden from visiblePhases() (see that computed), so the organizer
      // has no way to remove it by hand. Left alone, it would permanently
      // block both "Mode Tournoi" from reappearing (its gate is
      // phases().length === 0) and any future preset run on this category
      // (StructurePresetsService.create() requires a phase-less category).
      // Clean it up here instead, restoring a genuinely blank category.
      const onlySeedPhasesLeft = remaining.length > 0 && remaining.every((p) => p.isSeedPhase);
      if (onlySeedPhasesLeft) {
        await Promise.all(
          remaining.map((seedPhase) =>
            this.competitionFormatsService.deletePhase(
              organizationId,
              this.tournamentId,
              seedPhase.id,
            ),
          ),
        );
        remaining = [];
      }

      this.phases.set(remaining);
    } catch {
      this.errorMessage.set('admin.structure.errors.removePhase');
    }
  }

  protected groupNameFor(phaseId: string): string {
    return this.newGroupNameByPhase()[phaseId] ?? '';
  }

  protected onNewGroupNameChange(phaseId: string, value: string): void {
    this.newGroupNameByPhase.update((names) => ({ ...names, [phaseId]: value }));
  }

  protected async addGroup(phase: CompetitionPhase): Promise<void> {
    const organizationId = this.organization()?.id;
    const name = this.groupNameFor(phase.id).trim();
    if (!organizationId || !name) {
      return;
    }
    try {
      const group = await this.competitionFormatsService.createGroup(
        organizationId,
        this.tournamentId,
        phase.id,
        { name },
      );
      this.phases.update((phases) =>
        phases.map((p) => (p.id === phase.id ? { ...p, groups: [...p.groups, group] } : p)),
      );
      this.newGroupNameByPhase.update((names) => ({ ...names, [phase.id]: '' }));
      await this.applyPhaseRulesToGroup(phase.id, group.id);
    } catch {
      this.errorMessage.set('admin.structure.errors.addGroup');
    }
  }

  /** A new pool starts with its own default barème/no qualification rules -- immediately bring it in line with the rest of the phase, so "one setting per phase" holds even for pools added afterwards. */
  private async applyPhaseRulesToGroup(phaseId: string, groupId: string): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    const rule = this.phaseStandingRule().get(phaseId);
    if (rule) {
      await this.competitionFormatsService.updateStandingRule(
        organizationId,
        this.tournamentId,
        groupId,
        {
          winPoints: rule.winPoints,
          drawPoints: rule.drawPoints,
          lossPoints: rule.lossPoints,
          tieBreakOrder: rule.tieBreakOrder,
          supplementaryStandingEnabled: rule.supplementaryStandingEnabled,
          penaltyShootoutEnabled: rule.penaltyShootoutEnabled,
        },
      );
    }
    const ruleGroups = this.phaseQualificationRuleGroups().get(phaseId) ?? [];
    for (const ruleGroup of ruleGroups) {
      const created = await this.competitionFormatsService.createQualificationRule(
        organizationId,
        this.tournamentId,
        groupId,
        {
          fromPosition: ruleGroup.fromPosition,
          toPosition: ruleGroup.toPosition,
          targetPhaseId: ruleGroup.targetPhaseId,
        },
      );
      ruleGroup.ruleIdsByGroupId.set(groupId, created.id);
    }
    if (ruleGroups.length > 0) {
      this.phaseQualificationRuleGroups.update((map) => new Map(map).set(phaseId, [...ruleGroups]));
    }
  }

  protected async removeGroup(phase: CompetitionPhase, group: CompetitionGroup): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    try {
      await this.competitionFormatsService.deleteGroup(organizationId, this.tournamentId, group.id);
      this.phases.update((phases) =>
        phases.map((p) =>
          p.id === phase.id ? { ...p, groups: p.groups.filter((g) => g.id !== group.id) } : p,
        ),
      );
      this.newTeamIdToAssignByGroup.update((drafts) =>
        Object.fromEntries(Object.entries(drafts).filter(([id]) => id !== group.id)),
      );
      // Deleting the pool cascades its StandingRule/QualificationRule rows server-side --
      // drop the now-stale group id from the phase-level bookkeeping too.
      this.phaseQualificationRuleGroups.update((map) => {
        const ruleGroups = map.get(phase.id);
        if (!ruleGroups) {
          return map;
        }
        for (const ruleGroup of ruleGroups) {
          ruleGroup.ruleIdsByGroupId.delete(group.id);
        }
        return new Map(map).set(phase.id, [...ruleGroups]);
      });
    } catch {
      this.errorMessage.set('admin.structure.errors.removeGroup');
    }
  }

  protected standingRuleFor(phaseId: string): StandingRule | undefined {
    return this.phaseStandingRule().get(phaseId);
  }

  protected updateStandingRuleField(
    phaseId: string,
    field: keyof StandingRule,
    value: string,
  ): void {
    const numericValue = Number(value);
    this.phaseStandingRule.update((map) => {
      const rule = map.get(phaseId);
      if (!rule) {
        return map;
      }
      return new Map(map).set(phaseId, { ...rule, [field]: numericValue });
    });
  }

  protected toggleStandingRuleFlag(phaseId: string, field: keyof StandingRule, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.phaseStandingRule.update((map) => {
      const rule = map.get(phaseId);
      if (!rule) {
        return map;
      }
      return new Map(map).set(phaseId, { ...rule, [field]: checked });
    });
  }

  /** Saves the barème to every pool of this phase at once -- it's one setting per phase, not per pool. */
  protected async saveStandingRule(phase: CompetitionPhase): Promise<void> {
    const organizationId = this.organization()?.id;
    const rule = this.phaseStandingRule().get(phase.id);
    if (!organizationId || !rule || phase.groups.length === 0) {
      return;
    }
    const payload = {
      winPoints: rule.winPoints,
      drawPoints: rule.drawPoints,
      lossPoints: rule.lossPoints,
      tieBreakOrder: rule.tieBreakOrder,
      supplementaryStandingEnabled: rule.supplementaryStandingEnabled,
      penaltyShootoutEnabled: rule.penaltyShootoutEnabled,
    };
    try {
      const updated = await Promise.all(
        phase.groups.map((group) =>
          this.competitionFormatsService.updateStandingRule(
            organizationId,
            this.tournamentId,
            group.id,
            payload,
          ),
        ),
      );
      this.phaseStandingRule.update((map) => new Map(map).set(phase.id, updated[0]));
    } catch {
      this.errorMessage.set('admin.structure.errors.saveStandingRule');
    }
  }

  protected teamIdToAssignFor(groupId: string): string {
    return this.newTeamIdToAssignByGroup()[groupId] ?? '';
  }

  protected onNewTeamIdToAssignChange(groupId: string, teamId: string): void {
    this.newTeamIdToAssignByGroup.update((drafts) => ({ ...drafts, [groupId]: teamId }));
  }

  protected async assignTeamToGroup(groupId: string): Promise<void> {
    const organizationId = this.organization()?.id;
    const teamId = this.teamIdToAssignFor(groupId);
    if (!organizationId || !teamId) {
      return;
    }
    try {
      const updated = await this.teamsService.assignGroup(
        organizationId,
        this.tournamentId,
        teamId,
        groupId,
      );
      this.teams.update((teams) => teams.map((t) => (t.id === updated.id ? updated : t)));
      this.onNewTeamIdToAssignChange(groupId, '');
    } catch {
      this.errorMessage.set('admin.structure.errors.assignTeam');
    }
  }

  protected async unassignTeam(team: Team): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    try {
      const updated = await this.teamsService.assignGroup(
        organizationId,
        this.tournamentId,
        team.id,
        null,
      );
      this.teams.update((teams) => teams.map((t) => (t.id === updated.id ? updated : t)));
    } catch {
      this.errorMessage.set('admin.structure.errors.unassignTeam');
    }
  }

  protected qualificationRuleGroupsFor(phaseId: string): QualificationRuleGroup[] {
    return this.phaseQualificationRuleGroups().get(phaseId) ?? [];
  }

  protected qualificationRuleFormFor(phaseId: string) {
    return (
      this.newQualificationRuleFormByPhase()[phaseId] ?? {
        fromPosition: '1',
        toPosition: '1',
        targetPhaseId: '',
      }
    );
  }

  protected updateQualificationRuleField(
    phaseId: string,
    field: 'fromPosition' | 'toPosition',
    value: string,
  ): void {
    const current = this.qualificationRuleFormFor(phaseId);
    this.newQualificationRuleFormByPhase.update((forms) => ({
      ...forms,
      [phaseId]: { ...current, [field]: value },
    }));
  }

  protected onTargetPhaseChange(phaseId: string, targetPhaseId: string): void {
    const current = this.qualificationRuleFormFor(phaseId);
    this.newQualificationRuleFormByPhase.update((forms) => ({
      ...forms,
      [phaseId]: { ...current, targetPhaseId },
    }));
  }

  protected targetPhaseOptions(currentPhaseId: string): SelectOption[] {
    return [
      {
        value: '',
        label: this.transloco.translate(
          'admin.structure.targetPhaseLabel',
          {},
          this.languageService.language(),
        ),
        disabled: true,
      },
      ...this.otherPhases(currentPhaseId).map((target) => ({
        value: target.id,
        label: target.name,
      })),
    ];
  }

  /** Creates the rule on every pool of this phase at once -- it's one setting per phase, not per pool. */
  protected async addQualificationRule(phase: CompetitionPhase): Promise<void> {
    const organizationId = this.organization()?.id;
    const form = this.qualificationRuleFormFor(phase.id);
    if (!organizationId || !form.targetPhaseId || phase.groups.length === 0) {
      return;
    }
    const payload = {
      fromPosition: Number(form.fromPosition),
      toPosition: Number(form.toPosition),
      targetPhaseId: form.targetPhaseId,
    };
    try {
      const created = await Promise.all(
        phase.groups.map((group) =>
          this.competitionFormatsService.createQualificationRule(
            organizationId,
            this.tournamentId,
            group.id,
            payload,
          ),
        ),
      );
      const ruleGroup: QualificationRuleGroup = {
        key: `${payload.fromPosition}-${payload.toPosition}-${payload.targetPhaseId}`,
        fromPosition: payload.fromPosition,
        toPosition: payload.toPosition,
        targetPhaseId: payload.targetPhaseId,
        targetPhaseName: created[0].targetPhaseName,
        ruleIdsByGroupId: new Map(
          phase.groups.map((group, index) => [group.id, created[index].id]),
        ),
      };
      this.phaseQualificationRuleGroups.update((map) => {
        const next = new Map(map);
        next.set(phase.id, [...(next.get(phase.id) ?? []), ruleGroup]);
        return next;
      });
    } catch {
      this.errorMessage.set('admin.structure.errors.addQualificationRule');
    }
  }

  /** Removes the rule from every pool of this phase at once. */
  protected async removeQualificationRule(
    phase: CompetitionPhase,
    ruleGroup: QualificationRuleGroup,
  ): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    try {
      await Promise.all(
        [...ruleGroup.ruleIdsByGroupId.values()].map((ruleId) =>
          this.competitionFormatsService.deleteQualificationRule(
            organizationId,
            this.tournamentId,
            ruleId,
          ),
        ),
      );
      this.phaseQualificationRuleGroups.update((map) => {
        const next = new Map(map);
        next.set(
          phase.id,
          (next.get(phase.id) ?? []).filter((g) => g.key !== ruleGroup.key),
        );
        return next;
      });
    } catch {
      this.errorMessage.set('admin.structure.errors.removeQualificationRule');
    }
  }

  protected crossGroupRulesFor(phaseId: string): CrossGroupQualificationRule[] {
    return this.phaseCrossGroupRules().get(phaseId) ?? [];
  }

  protected crossGroupRuleFormFor(phaseId: string) {
    return (
      this.newCrossGroupRuleFormByPhase()[phaseId] ?? {
        position: '',
        bestCount: '',
        targetPhaseId: '',
      }
    );
  }

  protected updateCrossGroupRuleField(
    phaseId: string,
    field: 'position' | 'bestCount',
    value: string,
  ): void {
    const current = this.crossGroupRuleFormFor(phaseId);
    this.newCrossGroupRuleFormByPhase.update((forms) => ({
      ...forms,
      [phaseId]: { ...current, [field]: value },
    }));
  }

  protected onCrossGroupTargetPhaseChange(phaseId: string, targetPhaseId: string): void {
    const current = this.crossGroupRuleFormFor(phaseId);
    this.newCrossGroupRuleFormByPhase.update((forms) => ({
      ...forms,
      [phaseId]: { ...current, targetPhaseId },
    }));
  }

  protected async addCrossGroupRule(phase: CompetitionPhase): Promise<void> {
    const organizationId = this.organization()?.id;
    const form = this.crossGroupRuleFormFor(phase.id);
    const position = Number(form.position);
    const bestCount = Number(form.bestCount);
    if (!organizationId || !form.targetPhaseId || !position || !bestCount) {
      return;
    }
    try {
      const created = await this.competitionFormatsService.createCrossGroupQualificationRule(
        organizationId,
        this.tournamentId,
        phase.id,
        { position, bestCount, targetPhaseId: form.targetPhaseId },
      );
      this.phaseCrossGroupRules.update((map) => {
        const next = new Map(map);
        next.set(phase.id, [...(next.get(phase.id) ?? []), created]);
        return next;
      });
      this.newCrossGroupRuleFormByPhase.update((forms) => ({
        ...forms,
        [phase.id]: { position: '', bestCount: '', targetPhaseId: '' },
      }));
    } catch {
      this.errorMessage.set('admin.structure.errors.addCrossGroupRule');
    }
  }

  protected async removeCrossGroupRule(
    phase: CompetitionPhase,
    rule: CrossGroupQualificationRule,
  ): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    try {
      await this.competitionFormatsService.deleteCrossGroupQualificationRule(
        organizationId,
        this.tournamentId,
        rule.id,
      );
      this.phaseCrossGroupRules.update((map) => {
        const next = new Map(map);
        next.set(
          phase.id,
          (next.get(phase.id) ?? []).filter((r) => r.id !== rule.id),
        );
        return next;
      });
    } catch {
      this.errorMessage.set('admin.structure.errors.removeCrossGroupRule');
    }
  }

  protected otherPhases(currentPhaseId: string): CompetitionPhase[] {
    return this.phases().filter((phase) => phase.id !== currentPhaseId);
  }

  protected bracketFormFor(phaseId: string) {
    return (
      this.newBracketFormByPhase()[phaseId] ?? {
        name: '',
        size: '4',
        hasRankingMatch: false,
        fullPlacement: false,
      }
    );
  }

  protected onBracketFormChange(phaseId: string, field: 'name' | 'size', value: string): void {
    const current = this.bracketFormFor(phaseId);
    this.newBracketFormByPhase.update((forms) => ({
      ...forms,
      [phaseId]: { ...current, [field]: value },
    }));
  }

  protected onBracketRankingMatchChange(phaseId: string, event: Event): void {
    const current = this.bracketFormFor(phaseId);
    const checked = (event.target as HTMLInputElement).checked;
    this.newBracketFormByPhase.update((forms) => ({
      ...forms,
      [phaseId]: { ...current, hasRankingMatch: checked },
    }));
  }

  protected onBracketFullPlacementChange(phaseId: string, event: Event): void {
    const current = this.bracketFormFor(phaseId);
    const checked = (event.target as HTMLInputElement).checked;
    this.newBracketFormByPhase.update((forms) => ({
      ...forms,
      [phaseId]: { ...current, fullPlacement: checked },
    }));
  }

  protected async createBracket(phase: CompetitionPhase): Promise<void> {
    const organizationId = this.organization()?.id;
    const form = this.bracketFormFor(phase.id);
    if (!organizationId || !form.name.trim()) {
      return;
    }
    try {
      const bracket = await this.competitionFormatsService.createKnockoutBracket(
        organizationId,
        this.tournamentId,
        phase.id,
        {
          name: form.name.trim(),
          size: Number(form.size),
          hasRankingMatch: form.hasRankingMatch,
          fullPlacement: form.fullPlacement,
        },
      );
      this.phases.update((phases) =>
        phases.map((p) => (p.id === phase.id ? { ...p, knockoutBracket: bracket } : p)),
      );
    } catch {
      this.errorMessage.set('admin.structure.errors.createBracket');
    }
  }

  protected async removeBracket(phase: CompetitionPhase): Promise<void> {
    const organizationId = this.organization()?.id;
    const bracketId = phase.knockoutBracket?.id;
    if (!organizationId || !bracketId) {
      return;
    }
    try {
      await this.competitionFormatsService.deleteKnockoutBracket(
        organizationId,
        this.tournamentId,
        bracketId,
      );
      this.phases.update((phases) =>
        phases.map((p) => (p.id === phase.id ? { ...p, knockoutBracket: null } : p)),
      );
    } catch {
      this.errorMessage.set('admin.structure.errors.removeBracket');
    }
  }

  // Edited locally until "Enregistrer" is clicked -- matches (see below) are
  // now generated automatically as soon as a bracket's qualification rules
  // are complete (BracketsService.tryAutoGenerateMatches, backend), so by
  // the time this checkbox is visible its bracket usually already has
  // matches. hasRankingMatch is only read when matches are (re)generated, so
  // saving it here has no retroactive effect on a bracket already populated
  // -- same limitation the previous auto-save-on-toggle had, just no longer
  // silent about it (an explicit save action, not a checkbox that appears to
  // "just work").
  protected readonly bracketRankingMatchEditByBracket = signal<Record<string, boolean>>({});

  protected bracketRankingMatchFor(bracket: { id: string; hasRankingMatch: boolean }): boolean {
    return this.bracketRankingMatchEditByBracket()[bracket.id] ?? bracket.hasRankingMatch;
  }

  protected onBracketRankingMatchEditChange(bracketId: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.bracketRankingMatchEditByBracket.update((edits) => ({ ...edits, [bracketId]: checked }));
  }

  // « Classer toutes les places » -- same save flow (and same "next
  // generation" limitation) as the ranking match above.
  protected readonly bracketFullPlacementEditByBracket = signal<Record<string, boolean>>({});

  protected bracketFullPlacementFor(bracket: { id: string; fullPlacement?: boolean }): boolean {
    return this.bracketFullPlacementEditByBracket()[bracket.id] ?? !!bracket.fullPlacement;
  }

  protected onBracketFullPlacementEditChange(bracketId: string, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.bracketFullPlacementEditByBracket.update((edits) => ({ ...edits, [bracketId]: checked }));
  }

  protected async saveBracketRankingMatch(phase: CompetitionPhase): Promise<void> {
    const organizationId = this.organization()?.id;
    const bracket = phase.knockoutBracket;
    if (!organizationId || !bracket) {
      return;
    }
    const hasRankingMatch = this.bracketRankingMatchFor(bracket);
    const fullPlacement = this.bracketFullPlacementFor(bracket);
    try {
      const updated = await this.competitionFormatsService.updateKnockoutBracket(
        organizationId,
        this.tournamentId,
        bracket.id,
        { hasRankingMatch, fullPlacement },
      );
      const withoutBracket = (edits: Record<string, boolean>) =>
        Object.fromEntries(Object.entries(edits).filter(([id]) => id !== bracket.id));
      this.bracketRankingMatchEditByBracket.update(withoutBracket);
      this.bracketFullPlacementEditByBracket.update(withoutBracket);
      this.phases.update((phases) =>
        phases.map((p) => (p.id === phase.id ? { ...p, knockoutBracket: updated } : p)),
      );
    } catch {
      this.errorMessage.set('admin.structure.errors.toggleSetting');
    }
  }

  protected onPresetFormatChange(value: string): void {
    this.presetFormat.set(value as StructurePresetFormat);
    // Fields that don't apply to the newly chosen format are cleared, so a
    // stale value never sneaks into the payload built by
    // generateStructurePreset() (which only reads the fields relevant to
    // presetFormat() anyway, but this also keeps the form itself honest).
    if (value === 'KNOCKOUT_ONLY') {
      this.presetPoolCount.set('');
      this.presetBestOfPositionEnabled.set(false);
    } else if (value === 'POOLS_ONLY') {
      this.presetKnockoutName.set('');
      this.presetKnockoutHasRankingMatch.set(false);
      this.presetKnockoutFullPlacement.set(false);
      this.presetBestOfPositionEnabled.set(false);
    } else {
      this.presetKnockoutName.set('');
      this.presetKnockoutHasRankingMatch.set(false);
      this.presetKnockoutFullPlacement.set(false);
    }
  }

  protected onPresetKnockoutRankingMatchChange(event: Event): void {
    this.presetKnockoutHasRankingMatch.set((event.target as HTMLInputElement).checked);
  }

  protected onPresetKnockoutFullPlacementChange(event: Event): void {
    this.presetKnockoutFullPlacement.set((event.target as HTMLInputElement).checked);
  }

  protected onPresetTeamCountChange(value: string): void {
    this.presetTeamCount.set(value);
  }

  protected onPresetPoolCountChange(value: string): void {
    this.presetPoolCount.set(value);
  }

  protected onPresetKnockoutNameChange(value: string): void {
    this.presetKnockoutName.set(value);
  }

  protected onPresetMultiTierToggle(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.presetMultiTierEnabled.set(checked);
    if (checked) {
      // « Champions League », « Europa League »... prefilled, replacing the
      // single tier's default « Tableau final » (a name typed in is kept).
      this.presetTiers.update((tiers) => {
        const named = tiers.map((tier, index) =>
          !tier.name.trim() || tier.name === this.defaultTierName()
            ? { ...tier, name: this.competitionTierName(index) }
            : tier,
        );
        return named.length < 2
          ? [
              ...named,
              { name: this.competitionTierName(1), qualifiersPerPool: '', hasRankingMatch: false },
            ]
          : named;
      });
    } else {
      // Collapse back to a single tier -- keep its qualifiersPerPool/
      // hasRankingMatch values (still shown), but restore the default name.
      this.presetTiers.update((tiers) => [{ ...tiers[0], name: this.defaultTierName() }]);
    }
  }

  protected onPresetTierNameChange(index: number, value: string): void {
    this.presetTiers.update((tiers) =>
      tiers.map((tier, i) => (i === index ? { ...tier, name: value } : tier)),
    );
  }

  protected onPresetTierQualifiersChange(index: number, value: string): void {
    this.presetTiers.update((tiers) =>
      tiers.map((tier, i) => (i === index ? { ...tier, qualifiersPerPool: value } : tier)),
    );
  }

  protected onPresetTierRankingMatchChange(index: number, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.presetTiers.update((tiers) =>
      tiers.map((tier, i) => (i === index ? { ...tier, hasRankingMatch: checked } : tier)),
    );
  }

  protected onPresetTierFullPlacementChange(index: number, event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.presetTiers.update((tiers) =>
      tiers.map((tier, i) => (i === index ? { ...tier, fullPlacement: checked } : tier)),
    );
  }

  protected addPresetTier(): void {
    this.presetTiers.update((tiers) => [
      ...tiers,
      {
        name: this.competitionTierName(tiers.length),
        qualifiersPerPool: '',
        hasRankingMatch: false,
      },
    ]);
  }

  /** Several competitions: Champions League, Europa League, Conférence League, then « Palier 4 »... */
  private competitionTierName(index: number): string {
    const lang = this.languageService.language();
    return index < 3
      ? this.transloco.translate(
          `admin.structure.preset.competitionTierNames.${index + 1}`,
          {},
          lang,
        )
      : this.transloco.translate(
          'admin.structure.preset.defaultTierNameIndexed',
          { index: index + 1 },
          lang,
        );
  }

  protected removePresetTier(index: number): void {
    this.presetTiers.update((tiers) =>
      tiers.length > 1 ? tiers.filter((_, i) => i !== index) : tiers,
    );
  }

  protected onPresetBestOfPositionToggle(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.presetBestOfPositionEnabled.set(checked);
    // Pre-fill with the next free standing position -- the first one not
    // already claimed by a direct qualifier -- so the organizer usually
    // only has to fill in the count.
    if (checked && !this.presetBestOfPositionPosition()) {
      this.presetBestOfPositionPosition.set(String(this.presetTiersTotalQualifiersPerPool() + 1));
    }
  }

  protected onPresetBestOfPositionPositionChange(value: string): void {
    this.presetBestOfPositionPosition.set(value);
  }

  protected onPresetBestOfPositionBestCountChange(value: string): void {
    this.presetBestOfPositionBestCount.set(value);
  }

  /** « Même structure pour les autres catégories / divisions ». */
  protected readonly presetApplyToOthers = signal(false);

  /** The form as sent to structure-presets, for `teamCount` teams of a (division) scope. */
  private presetPayload(
    teamCount: number,
    divisionId: string | null,
  ): CreateStructurePresetPayload {
    const format = this.presetFormat();
    return {
      ...(this.divisionsSeparated() && { divisionId }),
      format,
      teamCount,
      ...(format !== 'KNOCKOUT_ONLY' && { poolCount: Number(this.presetPoolCount()) }),
      ...(format === 'POOLS_AND_KNOCKOUT' && {
        tiers: this.presetTiers().map((tier) => ({
          name: tier.name.trim(),
          qualifiersPerPool: Number(tier.qualifiersPerPool),
          hasRankingMatch: tier.hasRankingMatch,
          fullPlacement: !!tier.fullPlacement,
        })),
        ...(this.presetBestOfPositionEnabled() && {
          bestOfPosition: {
            position: Number(this.presetBestOfPositionPosition()),
            bestCount: Number(this.presetBestOfPositionBestCount()),
          },
        }),
      }),
      ...(format === 'KNOCKOUT_ONLY' && {
        ...(this.presetKnockoutName().trim() && {
          knockoutName: this.presetKnockoutName().trim(),
        }),
        hasRankingMatch: this.presetKnockoutHasRankingMatch(),
        fullPlacement: this.presetKnockoutFullPlacement(),
      }),
    };
  }

  /**
   * The same structure for every other category (division) that has none
   * yet, each with its own teams. Returns what to tell the organizer.
   */
  private async applyPresetToOthers(organizationId: string): Promise<string[]> {
    const lang = this.languageService.language();
    const current = `${this.selectedCategoryId()}|${this.divisionsSeparated() ? (this.selectedDivisionId() ?? 'none') : ''}`;
    const applied: string[] = [];
    const notes: string[] = [];
    for (const option of this.categoryOptions()) {
      if (option.value === current) continue;
      const [categoryId, divisionKey] = option.value.split('|');
      const divisionId = divisionKey === 'none' || !divisionKey ? null : divisionKey;
      const scopeDivision = this.divisionsSeparated() ? divisionId : undefined;
      try {
        const [phases, teams] = await Promise.all([
          this.competitionFormatsService.listPhases(
            organizationId,
            this.tournamentId,
            categoryId,
            scopeDivision,
          ),
          this.teamsService.listTeams(organizationId, this.tournamentId, categoryId, scopeDivision),
        ]);
        if (phases.length > 0) continue; // already structured: left as is
        const teamCount = teams.filter((team) => team.groupId === null).length;
        if (teamCount < 2) {
          notes.push(
            this.transloco.translate(
              'admin.structure.preset.othersNotEnoughTeams',
              { name: option.label },
              lang,
            ),
          );
          continue;
        }
        await this.competitionFormatsService.createStructurePreset(
          organizationId,
          this.tournamentId,
          categoryId,
          this.presetPayload(teamCount, divisionId),
        );
        applied.push(option.label);
      } catch (error) {
        const reason =
          error instanceof HttpErrorResponse &&
          typeof (error.error as { message?: unknown })?.message === 'string'
            ? (error.error as { message: string }).message
            : this.transloco.translate('admin.structure.preset.errors.generic', {}, lang);
        notes.push(
          this.transloco.translate(
            'admin.structure.preset.othersFailed',
            { name: option.label, reason },
            lang,
          ),
        );
      }
    }
    return [
      ...(applied.length
        ? [
            this.transloco.translate(
              'admin.structure.preset.othersApplied',
              { names: applied.join(', ') },
              lang,
            ),
          ]
        : []),
      ...notes,
    ];
  }

  protected async generateStructurePreset(): Promise<void> {
    const organizationId = this.organization()?.id;
    const categoryId = this.selectedCategoryId();
    if (!organizationId || !categoryId || !this.presetCanSubmit() || this.presetSubmitting()) {
      return;
    }
    this.presetSubmitting.set(true);
    this.presetError.set(null);
    this.presetSuccessMessage.set(null);
    const format = this.presetFormat();
    const poolCount = this.presetPoolCount();
    try {
      const result = await this.competitionFormatsService.createStructurePreset(
        organizationId,
        this.tournamentId,
        categoryId,
        this.presetPayload(Number(this.presetTeamCount()), this.selectedDivisionId()),
      );
      // Before the form is reset: the others get the very same settings.
      const othersSummary =
        this.presetApplyToOthers() && this.categoryOptions().length > 1
          ? await this.applyPresetToOthers(organizationId)
          : [];
      this.resetPresetForm();
      const lang = this.languageService.language();
      const tiersSummary = result.tiers
        .map((tier) =>
          this.transloco.translate(
            'admin.structure.preset.tierSummaryItem',
            { name: tier.name, size: tier.bracketSize },
            lang,
          ),
        )
        .join(', ');
      const successKey =
        format === 'POOLS_ONLY'
          ? 'successPoolsOnly'
          : format === 'KNOCKOUT_ONLY'
            ? 'successKnockoutOnly'
            : 'successMixed';
      this.presetSuccessMessage.set(
        [
          this.transloco.translate(
            `admin.structure.preset.${successKey}`,
            { poolCount, tiersSummary },
            lang,
          ),
          ...othersSummary,
        ].join(' '),
      );
      await this.loadCategoryData();
    } catch (error) {
      this.presetError.set(
        error instanceof HttpErrorResponse &&
          typeof (error.error as { message?: unknown })?.message === 'string'
          ? (error.error as { message: string }).message
          : this.transloco.translate(
              'admin.structure.preset.errors.generic',
              {},
              this.languageService.language(),
            ),
      );
    } finally {
      this.presetSubmitting.set(false);
    }
  }
}
