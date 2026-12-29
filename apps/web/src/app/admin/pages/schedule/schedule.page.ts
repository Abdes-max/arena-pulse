import { TournamentReviewPage } from '../review/tournament-review.page';
import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AssetUrlService } from 'api-client';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Button, Select, SelectOption, TextField } from 'design-system';
import { LanguageService } from 'design-tokens';
import { AuthService } from '../../core/auth.service';
import { CompetitionFormatsService } from '../../core/competition-formats.service';
import {
  Category,
  CompetitionPhase,
  CompetitionPhaseType,
  Match,
  MatchOfficial,
  Referee,
  Team,
  TimeSlot,
  TournamentDetail,
  Venue,
} from '../../core/models';
import { RefereesService } from '../../core/referees.service';
import { ScheduleExistsError, ScheduleService } from '../../core/schedule.service';
import { SnackbarService } from '../../../core/snackbar.service';
import { TeamsService } from '../../core/teams.service';
import { TimeSlotsService } from '../../core/timeslots.service';
import { TournamentsService } from '../../core/tournaments.service';
import { FieldSelector } from '../../shared/field-selector';
import { PrerequisitesDialog } from '../../shared/prerequisites-dialog/prerequisites-dialog';
import { summarizeSchedule } from '../../shared/schedule-summary';
import {
  buildCompetitionScopes,
  CompetitionScope,
  matchRoundLabel,
  RoundLabelLang,
  scheduleRotationGapMs,
} from 'shared-models';
import { showErrorsInSnackbar } from '../../../core/error-snackbar';

/** The category select's « Tous » option: the whole event. */
const ALL_SCOPES = '__all__';

// Adding a slot: just a length; it goes right after the field's last slot.
interface TimeSlotDraft {
  minutes: string;
  label: string;
}

@Component({
  selector: 'app-schedule-page',
  imports: [
    PrerequisitesDialog,
    RouterLink,
    Button,
    Select,
    TextField,
    NgTemplateOutlet,
    FieldSelector,
    TournamentReviewPage,
    TranslocoPipe,
  ],
  templateUrl: './schedule.page.html',
  styleUrl: './schedule.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SchedulePage {
  private scopeGeneration = 0;
  private teamsRequestGeneration = 0;
  private phasesRequestGeneration = 0;
  private matchesRequestGeneration = 0;
  private scheduleGenerationRequest = 0;
  private bracketGenerationRequest = 0;
  private readonly route = inject(ActivatedRoute);
  private readonly authService = inject(AuthService);
  private readonly tournamentsService = inject(TournamentsService);
  private readonly competitionFormatsService = inject(CompetitionFormatsService);
  private readonly scheduleService = inject(ScheduleService);
  private readonly timeSlotsService = inject(TimeSlotsService);
  private readonly refereesService = inject(RefereesService);
  private readonly teamsService = inject(TeamsService);
  private readonly assetUrl = inject(AssetUrlService);
  private readonly languageService = inject(LanguageService);
  private readonly transloco = inject(TranslocoService);
  private readonly snackbar = inject(SnackbarService);

  protected readonly organization = computed(() => this.authService.organizations()[0] ?? null);
  protected readonly tournamentId = this.route.snapshot.paramMap.get('tournamentId')!;

  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);
  // Anomalies show in the red snackbar, not inline (see showErrorsInSnackbar).
  private readonly errorSnackbar = showErrorsInSnackbar(this.errorMessage);
  protected readonly generating = signal(false);

  // Only startDate/endDate (set on Général) are actually used here, as the
  // bounds the schedule-generation date must fall within -- see
  // isStartDateTimeWithinTournamentRange below. Kept as the full
  // TournamentDetail rather than two bare signals since it's already
  // fetched as one object alongside categories/venues/referees in
  // loadCategories.
  protected readonly tournament = signal<TournamentDetail | null>(null);
  protected readonly categories = signal<Category[]>([]);
  protected readonly selectedCategoryId = signal('');
  protected readonly selectedDivisionId = signal<string | null>(null);
  protected readonly scopes = signal<CompetitionScope[]>([]);
  protected readonly divisionsSeparated = computed(
    () => this.tournament()?.divisionsAsSeparateCompetitions ?? false,
  );
  protected readonly phases = signal<CompetitionPhase[]>([]);
  // Poules, Élimination directe, or Tous (both together, view-only -- the
  // generation form always targets one specific type, never "Tous"). Never
  // an individual named phase -- with several knockout tiers (see
  // qualification multi-compétitions), they must all be generated together,
  // so there's nothing to gain from picking one tier at a time here the way
  // the manual Structure page still does.
  protected readonly selectedPhaseType = signal<CompetitionPhaseType | 'ALL'>('GROUP_STAGE');
  protected readonly venues = signal<Venue[]>([]);
  protected readonly matches = signal<Match[]>([]);
  protected readonly referees = signal<Referee[]>([]);
  protected readonly teams = signal<Team[]>([]);
  protected readonly teamsCanReferee = signal(false);
  protected readonly timeSlotsByField = signal<Map<string, TimeSlot[]>>(new Map());
  protected readonly newSlotDrafts = signal<Map<string, TimeSlotDraft>>(new Map());
  protected readonly draggedMatchId = signal<string | null>(null);
  // Tap-to-move: touchscreens don't fire the native HTML5 drag events this
  // grid otherwise relies on (draggable/dragstart/dragover/drop -- neither
  // iOS Safari nor Chrome/Android translate touch gestures into them for an
  // arbitrary element). This is a second, independent way to do the same
  // move -- tap a match to select it, then tap an empty slot to place it
  // there (or tap the same match again to cancel) -- purely additive, the
  // existing mouse drag-and-drop above is untouched.
  protected readonly selectedMatchId = signal<string | null>(null);

  protected readonly selectedFieldIds = signal<string[]>([]);
  protected readonly summary = computed(() => {
    const type = this.selectedPhaseType();
    return summarizeSchedule(
      this.matches().filter((match) =>
        type === 'GROUP_STAGE'
          ? match.groupId !== null
          : type === 'KNOCKOUT'
            ? match.knockoutBracketId !== null
            : true,
      ),
    );
  });
  protected readonly startDateTime = signal('');
  protected readonly shifting = signal(false);
  // « Générer tout le tournoi » : every category (and division) at once,
  // taking turns on every field, knockouts after the pools and this break.
  // Offered as soon as there is more than one competition.
  protected readonly fullScheduleAvailable = computed(() => this.categoryOptions().length > 1);
  /**
   * « Tous » (first option of the category select, the default): the whole
   * event -- every category's matches in the grid, generation of the whole
   * tournament in the order below. Only with more than one competition.
   */
  private readonly allScopes = signal(true);
  protected readonly showingAll = computed(() => this.allScopes() && this.fullScheduleAvailable());
  /** Whole tournament (« Tous »), or the selected category alone. */
  protected readonly generationScope = computed<'tournament' | 'category'>(() =>
    this.showingAll() ? 'tournament' : 'category',
  );
  /** What the page shows: ALL_SCOPES, or the selected category's option value. */
  protected readonly viewKey = computed(() =>
    this.showingAll() ? ALL_SCOPES : this.selectedCategoryOption(),
  );
  /** The organizer's turn order of categories (option values), remembered per tournament. */
  private readonly competitionOrder = signal<string[]>([]);
  protected readonly orderedCompetitions = computed(() => {
    const options = this.categoryOptions();
    const order = this.competitionOrder();
    const known = order
      .map((value) => options.find((option) => option.value === value))
      .filter((option): option is SelectOption => option !== undefined);
    return [...known, ...options.filter((option) => !order.includes(option.value))];
  });
  protected readonly selectedCategoryLabel = computed(
    () =>
      this.categoryOptions().find((option) => option.value === this.selectedCategoryOption())
        ?.label ?? '',
  );
  protected readonly breakBetweenPhasesMinutes = signal('15');
  /** « Faire tourner les équipes sur tous les terrains ». */
  protected readonly balanceFields = signal(true);
  /** Set while asking to replace the existing calendar (what it holds). */
  protected readonly overwriteConfirm = signal<{ matches: number; played: number } | null>(null);
  protected readonly matchDurationMinutes = signal('');
  protected readonly breakDurationMinutes = signal('');
  protected readonly refereesPerMatch = signal('');

  // Excludes the fictitious pool phase a KNOCKOUT_ONLY structure preset
  // creates to seed its bracket from (isSeedPhase) -- it never has matches,
  // so treating it as a real pool phase here would offer a useless "Poules"
  // tab and force entering a "temps de pause après les poules" that makes no
  // sense when there are no pools to pause after.
  protected readonly groupStagePhase = computed(
    () => this.phases().find((phase) => phase.type === 'GROUP_STAGE' && !phase.isSeedPhase) ?? null,
  );
  protected readonly knockoutPhases = computed(() =>
    this.phases()
      .filter((phase) => phase.type === 'KNOCKOUT')
      .sort((a, b) => a.position - b.position),
  );

  protected readonly categoryOptions = computed<SelectOption[]>(() =>
    this.scopes().map((scope) => ({ value: scope.key, label: this.scopeLabel(scope) })),
  );
  protected readonly selectedCategoryOption = computed(
    () => `${this.selectedCategoryId()}|${this.selectedDivisionId() ?? 'none'}`,
  );
  /** The category select: « Tous » first when there is more than one competition. */
  protected readonly scopeSelectOptions = computed<SelectOption[]>(() => {
    const options = this.categoryOptions();
    if (options.length < 2) return options;
    const lang = this.languageService.language();
    return [
      {
        value: ALL_SCOPES,
        label: this.transloco.translate('admin.schedule.allCompetitions', {}, lang),
      },
      ...options,
    ];
  });
  protected readonly phaseTypeOptions = computed<SelectOption[]>(() => {
    const lang = this.languageService.language();
    const options: SelectOption[] = [];
    if (this.groupStagePhase() || this.knockoutPhases().length > 0) {
      options.push({
        value: 'ALL',
        label: this.transloco.translate('admin.schedule.allOption', {}, lang),
      });
    }
    if (this.groupStagePhase()) {
      options.push({
        value: 'GROUP_STAGE',
        label: this.groupStagePhase()!.name,
      });
    }
    if (this.knockoutPhases().length > 0) {
      options.push({
        value: 'KNOCKOUT',
        label: this.transloco.translate('admin.structure.typeKnockout', {}, lang),
      });
    }
    return options;
  });

  protected readonly fields = computed(() =>
    this.venues().flatMap((venue) =>
      venue.fields.map((field) => ({ ...field, venueName: venue.name })),
    ),
  );

  // Explicit left/right controls above the grid, not just the browser's own
  // scrollbar -- with many terrains, the horizontal overflow isn't always
  // obvious at a glance.
  private readonly gridScroller = viewChild<ElementRef<HTMLDivElement>>('gridScroller');

  protected scrollGrid(direction: 'left' | 'right'): void {
    const element = this.gridScroller()?.nativeElement;
    if (!element) {
      return;
    }
    const amount = element.clientWidth * 0.8 * (direction === 'left' ? -1 : 1);
    element.scrollBy({ left: amount, behavior: 'smooth' });
  }

  protected readonly matchBySlotId = computed(() => {
    const map = new Map<string, Match>();
    for (const match of this.matches()) {
      if (match.timeSlot) {
        map.set(match.timeSlot.id, match);
      }
    }
    return map;
  });

  // No referee ever assigned to the tournament -- showing an always-empty
  // "+ Arbitre…" picker on every match is just noise, and there's nothing
  // meaningful "Arbitres par match" could generate either.
  protected readonly hasReferees = computed(() => this.referees().length > 0);

  /** « Avant de continuer »: categories, fields or teams missing -- filled in right here. */
  protected readonly prerequisitesOpen = signal(true);
  protected readonly reviewVersion = signal(0);

  protected onPrerequisitesClosed(saved: boolean): void {
    this.prerequisitesOpen.set(false);
    if (saved) {
      this.reloadAfterPrerequisites();
    }
  }

  protected onPrerequisitesCompleted(): void {
    this.prerequisitesOpen.set(false);
    this.reloadAfterPrerequisites();
  }

  private reloadAfterPrerequisites(): void {
    this.reviewVersion.update((version) => version + 1);
    void this.loadCategories();
  }

  constructor() {
    this.restoreCompetitionOrder();
    void this.loadCategories();
  }

  private async loadCategories(): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    try {
      const [categories, venues, tournament, referees] = await Promise.all([
        this.tournamentsService.listCategories(organizationId, this.tournamentId),
        this.tournamentsService.listVenues(organizationId, this.tournamentId),
        this.tournamentsService.getTournament(organizationId, this.tournamentId),
        this.refereesService.listReferees(organizationId, this.tournamentId),
      ]);
      this.categories.set(categories);
      this.venues.set(venues);
      // Every field selected by default (the organizer unticks the ones
      // not used); a choice already made is kept on reload.
      const fieldIds = venues.flatMap((venue) => venue.fields.map((field) => field.id));
      this.selectedFieldIds.update((selected) => {
        const kept = selected.filter((id) => fieldIds.includes(id));
        return kept.length > 0 ? kept : fieldIds;
      });
      this.tournament.set(tournament);
      this.teamsCanReferee.set(tournament.teamsCanReferee);
      this.referees.set(referees);
      const allTeams = await this.teamsService.listTeams(organizationId, this.tournamentId);
      const categoriesWithUnassignedTeams = new Set(
        categories
          .filter((category) =>
            allTeams.some((team) => team.categoryId === category.id && team.divisionId === null),
          )
          .map((category) => category.id),
      );
      const previousScopeKey = this.selectedCategoryOption();
      const scopes = buildCompetitionScopes(
        categories,
        tournament.divisionsAsSeparateCompetitions ?? false,
        categoriesWithUnassignedTeams,
      );
      this.scopes.set(scopes);
      // Pre-fills the generation form's own start field with Général's
      // startDate (date only -- datetime-local still needs a time, defaulted to a
      // typical 09:00 kickoff for the organizer to adjust) so there's one less thing to
      // retype when just opening this page, not a default that could ever
      // clobber something the organizer already typed (load() only runs
      // once, before startDateTime could hold anything else).
      if (tournament.startDate) {
        this.startDateTime.set(`${tournament.startDate.slice(0, 10)}T09:00`);
      }
      await this.loadTimeSlots();
      if (categories.length > 0) {
        const selectedScope = scopes.find((scope) => scope.key === previousScopeKey) ?? scopes[0];
        if (selectedScope) {
          // « Tous » stays (the default) unless a category was picked.
          this.setScope(selectedScope);
        }
        await this.loadTeams();
        await this.loadPhases();
      }
    } catch {
      this.errorMessage.set('admin.schedule.errors.loadCategories');
    } finally {
      this.loading.set(false);
    }
  }

  private async loadTimeSlots(): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    const entries = await Promise.all(
      this.fields().map(
        async (field) =>
          [
            field.id,
            await this.timeSlotsService.listTimeSlots(organizationId, this.tournamentId, field.id),
          ] as const,
      ),
    );
    this.timeSlotsByField.set(new Map(entries));
  }

  protected async onCategoryChange(value: string): Promise<void> {
    if (value === ALL_SCOPES) {
      const current = this.scopes().find((item) => item.key === this.selectedCategoryOption());
      if (!current) return;
      this.setScope(current, true);
    } else {
      const scope = this.scopes().find((item) => item.key === value);
      if (!scope) return;
      this.setScope(scope, false);
    }
    await this.loadTeams();
    await this.loadPhases();
  }

  /** `all`: « Tous » -- the scope stays the one a later category pick starts from. */
  private setScope(scope: CompetitionScope, all = this.allScopes()): void {
    const previousViewKey = this.viewKey();
    this.selectedCategoryId.set(scope.categoryId);
    this.selectedDivisionId.set(scope.divisionId);
    this.allScopes.set(all);
    if (previousViewKey !== this.viewKey()) {
      this.scopeGeneration++;
      this.teamsRequestGeneration++;
      this.phasesRequestGeneration++;
      this.matchesRequestGeneration++;
      this.scheduleGenerationRequest++;
      this.bracketGenerationRequest++;
      this.teams.set([]);
      this.phases.set([]);
      this.matches.set([]);
      this.generating.set(false);
    }
  }

  private isCurrentScope(generation: number, scopeKey: string): boolean {
    return this.scopeGeneration === generation && this.viewKey() === scopeKey;
  }

  private scopeLabel(scope: CompetitionScope): string {
    const category = this.categories().find((item) => item.id === scope.categoryId);
    const division = category?.divisions.find((item) => item.id === scope.divisionId);
    if (!this.divisionsSeparated() || (!division && category?.divisions.length === 0)) {
      return category?.name ?? '';
    }
    return `${category?.name ?? ''} – ${division?.name ?? this.transloco.translate('admin.structure.noDivision')}`;
  }

  private async loadTeams(): Promise<void> {
    const organizationId = this.organization()?.id;
    const categoryId = this.selectedCategoryId();
    if (!organizationId || !categoryId) {
      return;
    }
    const scopeKey = this.viewKey();
    const scopeGeneration = this.scopeGeneration;
    const requestGeneration = ++this.teamsRequestGeneration;
    try {
      const teams = this.showingAll()
        ? await this.teamsService.listTeams(organizationId, this.tournamentId)
        : await this.teamsService.listTeams(
            organizationId,
            this.tournamentId,
            categoryId,
            this.divisionsSeparated() ? this.selectedDivisionId() : undefined,
          );
      if (
        requestGeneration === this.teamsRequestGeneration &&
        this.isCurrentScope(scopeGeneration, scopeKey)
      ) {
        this.teams.set(teams);
      }
    } catch {
      if (
        requestGeneration === this.teamsRequestGeneration &&
        this.isCurrentScope(scopeGeneration, scopeKey)
      ) {
        this.errorMessage.set('admin.schedule.errors.loadTeams');
      }
    }
  }

  private async loadPhases(): Promise<void> {
    const organizationId = this.organization()?.id;
    const categoryId = this.selectedCategoryId();
    if (!organizationId || !categoryId) {
      return;
    }
    const scopeKey = this.viewKey();
    const scopeGeneration = this.scopeGeneration;
    const requestGeneration = ++this.phasesRequestGeneration;
    this.matches.set([]);
    try {
      const scopes = this.showingAll()
        ? this.scopes()
        : [{ categoryId, divisionId: this.selectedDivisionId() }];
      const phases = (
        await Promise.all(
          scopes.map(async (scope) =>
            (
              await this.competitionFormatsService.listPhases(
                organizationId,
                this.tournamentId,
                scope.categoryId,
                this.divisionsSeparated() ? scope.divisionId : undefined,
              )
            ).map((phase) => ({ ...phase, categoryId: scope.categoryId })),
          ),
        )
      ).flat();
      if (
        requestGeneration !== this.phasesRequestGeneration ||
        !this.isCurrentScope(scopeGeneration, scopeKey)
      ) {
        return;
      }
      this.phases.set(phases);
      this.selectedPhaseType.set('ALL');
      await this.onPhaseTypeSelected();
    } catch {
      if (
        requestGeneration === this.phasesRequestGeneration &&
        this.isCurrentScope(scopeGeneration, scopeKey)
      ) {
        this.errorMessage.set('admin.schedule.errors.loadPhases');
      }
    }
  }

  private async onPhaseTypeSelected(): Promise<void> {
    if (this.groupStagePhase()) {
      const phase = this.groupStagePhase();
      if (phase) {
        this.matchDurationMinutes.set(String(phase.matchDurationMinutes));
        this.breakDurationMinutes.set(String(phase.breakDurationMinutes));
        // Empty (not '0') when there's no referee -- the field itself is
        // hidden in that case, and generateSchedule() treats an empty
        // string as "omit", whereas '0' would be sent as-is and rejected by
        // the backend's @Min(1) validation.
        this.refereesPerMatch.set(this.hasReferees() ? String(phase.refereesPerMatch) : '');
      }
    } else {
      // Tier 1 leads -- same convention as the qualification-tiers feature
      // (best-of-position joins tier 1's bracket), the organizer can still
      // override before generating.
      const tier1 = this.knockoutPhases()[0];
      if (tier1) {
        this.matchDurationMinutes.set(String(tier1.matchDurationMinutes));
        this.breakDurationMinutes.set(String(tier1.breakDurationMinutes));
      }
    }
    await this.loadMatches();
  }

  // "Vérifier mon programme" at the bottom (key numbers + publish).
  private readonly review = viewChild(TournamentReviewPage);

  private async loadMatches(): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    const scopeKey = this.viewKey();
    const scopeGeneration = this.scopeGeneration;
    const requestGeneration = ++this.matchesRequestGeneration;
    // Every real phase shown (« Tous »: of every category).
    const phases = this.phases().filter((phase) => !phase.isSeedPhase);
    try {
      // Every phase, whatever the filter: a slot holding a match of another
      // phase must never look free in the grid.
      const results = await Promise.all(
        phases.map((phase) =>
          this.scheduleService.listMatches(organizationId, this.tournamentId, phase.id),
        ),
      );
      if (
        requestGeneration !== this.matchesRequestGeneration ||
        !this.isCurrentScope(scopeGeneration, scopeKey)
      ) {
        return;
      }
      this.matches.set(results.flat());
      // « Tous »: the review gets the whole event from here, no refetch.
      this.review()?.reload(
        this.showingAll()
          ? { teams: this.teams(), phases: this.phases(), matches: this.matches() }
          : undefined,
      );
    } catch {
      if (
        requestGeneration === this.matchesRequestGeneration &&
        this.isCurrentScope(scopeGeneration, scopeKey)
      ) {
        this.errorMessage.set('admin.schedule.errors.loadMatches');
      }
    }
  }

  // Phases contributing matches to the current filter -- both for GROUP_STAGE/KNOCKOUT and 'ALL'.
  private activePhases(): CompetitionPhase[] {
    const type = this.selectedPhaseType();
    const groupPhase = this.groupStagePhase();
    if (type === 'GROUP_STAGE') {
      return groupPhase ? [groupPhase] : [];
    }
    if (type === 'KNOCKOUT') {
      return this.knockoutPhases();
    }
    return [...(groupPhase ? [groupPhase] : []), ...this.knockoutPhases()];
  }

  protected onStartDateTimeChange(value: string): void {
    this.startDateTime.set(value);
  }

  // Compares calendar days only, not full instants -- Général's
  // startDate/endDate carry no real time-of-day (always stored at UTC
  // midnight, see tournament-form.page.ts's own date fields), so comparing
  // full Date instants would reject a perfectly valid local morning kickoff
  // sitting right at that UTC-midnight boundary. true (no rejection) when
  // the tournament has neither bound set, same "nothing to check against"
  // reasoning as elsewhere in this codebase.
  private isStartDateTimeWithinTournamentRange(startDateTime: string): boolean {
    const tournament = this.tournament();
    if (!tournament) {
      return true;
    }
    const pickedDay = startDateTime.slice(0, 10);
    if (tournament.startDate && pickedDay < tournament.startDate.slice(0, 10)) {
      return false;
    }
    if (tournament.endDate && pickedDay > tournament.endDate.slice(0, 10)) {
      return false;
    }
    return true;
  }

  protected onMatchDurationChange(value: string): void {
    this.matchDurationMinutes.set(value);
  }

  protected onBreakDurationChange(value: string): void {
    this.breakDurationMinutes.set(value);
  }

  protected onRefereesPerMatchChange(value: string): void {
    this.refereesPerMatch.set(value);
  }
  /** Set while asking to empty the calendar (of the chosen scope). */
  protected readonly resetConfirm = signal(false);

  /** « Vider le calendrier »: asks first -- scores are lost too. */
  protected resetSchedule(): void {
    this.overwriteConfirm.set(null);
    this.resetConfirm.set(true);
  }

  /**
   * Empties the whole tournament's calendar, or the selected category's
   * (division's) -- pools and knockouts alike, following the same choice as
   * the generation.
   */
  protected async confirmResetSchedule(): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    this.resetConfirm.set(false);
    try {
      const wholeTournament =
        this.fullScheduleAvailable() && this.generationScope() === 'tournament';
      await this.scheduleService.resetFullSchedule(
        organizationId,
        this.tournamentId,
        wholeTournament ? undefined : this.generationCompetitions(),
      );
      this.matches.set([]);
      await Promise.all([this.loadMatches(), this.loadTimeSlots()]);
    } catch {
      this.errorMessage.set('admin.schedule.errors.resetSchedule');
    }
  }

  /**
   * « Générer tout le tournoi »: every category and division in one go,
   * taking turns on every field, then the knockouts after the break. An
   * existing calendar is replaced only once the organizer confirmed it
   * (`overwrite`, after the 409 SCHEDULE_EXISTS that says what it holds).
   */
  protected async generateFullSchedule(overwrite = false): Promise<void> {
    const organizationId = this.organization()?.id;
    const fieldIds = this.selectedFieldIds();
    const startDateTime = this.startDateTime();
    if (!organizationId || this.generating()) {
      return;
    }
    if (this.fields().length === 0) {
      this.prerequisitesOpen.set(true);
      return;
    }
    if (fieldIds.length === 0) {
      this.errorMessage.set('admin.schedule.errors.selectFieldForSchedule');
      return;
    }
    if (!startDateTime) {
      this.errorMessage.set('admin.schedule.errors.enterStartDateForSchedule');
      return;
    }
    if (!this.isStartDateTimeWithinTournamentRange(startDateTime)) {
      this.errorMessage.set('admin.schedule.errors.startDateOutsideTournamentRange');
      return;
    }
    this.errorMessage.set(null);
    this.overwriteConfirm.set(null);
    this.generating.set(true);
    try {
      const result = await this.scheduleService.generateFullSchedule(
        organizationId,
        this.tournamentId,
        {
          fieldIds,
          startDateTime: new Date(startDateTime).toISOString(),
          alternate: true,
          balanceFields: this.balanceFields(),
          competitions: this.generationCompetitions(),
          breakBetweenPhasesMinutes: Number(this.breakBetweenPhasesMinutes()) || 0,
          matchDurationMinutes: this.matchDurationMinutes()
            ? Number(this.matchDurationMinutes())
            : undefined,
          breakDurationMinutes: this.breakDurationMinutes()
            ? Number(this.breakDurationMinutes())
            : undefined,
          refereesPerMatch: this.refereesPerMatch() ? Number(this.refereesPerMatch()) : undefined,
          overwrite,
        },
      );
      this.snackbar.success(
        this.transloco.translate('admin.schedule.full.success', { matches: result.matches }),
      );
      await Promise.all([this.loadMatches(), this.loadTimeSlots()]);
    } catch (error) {
      const existing =
        error instanceof HttpErrorResponse && error.status === 409
          ? (error.error as Partial<ScheduleExistsError> | null)
          : null;
      if (existing?.code === 'SCHEDULE_EXISTS') {
        this.overwriteConfirm.set({
          matches: existing.matches ?? 0,
          played: existing.played ?? 0,
        });
      } else {
        this.errorMessage.set('admin.schedule.full.errorGeneric');
      }
    } finally {
      this.generating.set(false);
    }
  }

  /** "categoryId|divisionId" keys the API expects, from the category options. */
  private generationCompetitions(): string[] {
    const toKey = (value: string) => value.replace(/\|none$/, '|');
    if (!this.fullScheduleAvailable() || this.generationScope() === 'category') {
      return [toKey(this.selectedCategoryOption())];
    }
    return this.orderedCompetitions().map((option) => toKey(option.value));
  }

  protected moveCompetition(index: number, delta: -1 | 1): void {
    const values = this.orderedCompetitions().map((option) => option.value);
    const target = index + delta;
    if (target < 0 || target >= values.length) {
      return;
    }
    [values[index], values[target]] = [values[target], values[index]];
    this.competitionOrder.set(values);
    try {
      localStorage.setItem(this.orderStorageKey(), JSON.stringify(values));
    } catch {
      // Storage unavailable: the order still holds until the page is left.
    }
  }

  private orderStorageKey(): string {
    return `tournarena.scheduleOrder.${this.tournamentId}`;
  }

  private restoreCompetitionOrder(): void {
    try {
      const saved = JSON.parse(localStorage.getItem(this.orderStorageKey()) ?? '[]') as unknown;
      if (Array.isArray(saved)) {
        this.competitionOrder.set(
          saved.filter((value): value is string => typeof value === 'string'),
        );
      }
    } catch {
      // Nothing saved, or unreadable: category order.
    }
  }

  protected cancelOverwrite(): void {
    this.overwriteConfirm.set(null);
  }

  /**
   * "On a 5 minutes de retard": moves every upcoming match of the whole
   * tournament -- categories share fields (and take turns on them), so they
   * all move together.
   */
  protected async shiftSchedule(minutes: number): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId || this.shifting()) {
      return;
    }
    this.errorMessage.set(null);
    this.shifting.set(true);
    try {
      await this.scheduleService.shiftTournament(organizationId, this.tournamentId, minutes);
    } catch (error) {
      this.errorMessage.set(
        error instanceof HttpErrorResponse && error.status === 409
          ? 'admin.schedule.errors.shiftConflict'
          : 'admin.schedule.errors.shiftGeneric',
      );
    } finally {
      await this.loadMatches();
      await this.loadTimeSlots();
      this.shifting.set(false);
    }
  }

  /**
   * The break between the pools and the knockouts of what is shown: from
   * the end of the last pool match to the start of the first knockout.
   * Null without both, or when they overlap (categories generated apart).
   */
  protected readonly phaseBreak = computed(() => {
    let poolsEnd = 0;
    let knockoutsStart = Infinity;
    for (const match of this.matches()) {
      if (!match.timeSlot) continue;
      if (match.groupId) {
        poolsEnd = Math.max(poolsEnd, new Date(match.timeSlot.endTime).getTime());
      } else if (match.knockoutBracketId) {
        knockoutsStart = Math.min(knockoutsStart, new Date(match.timeSlot.startTime).getTime());
      }
    }
    if (!poolsEnd || knockoutsStart === Infinity || knockoutsStart < poolsEnd) return null;
    return {
      start: new Date(poolsEnd).toISOString(),
      end: new Date(knockoutsStart).toISOString(),
      minutes: Math.round((knockoutsStart - poolsEnd) / 60_000),
    };
  });

  /** Per field, the slot the break marker goes before (the first one after the pools). */
  protected readonly breakIndexByField = computed(() => {
    const pause = this.phaseBreak();
    const indexes = new Map<string, number>();
    if (!pause) return indexes;
    const start = new Date(pause.start).getTime();
    for (const [fieldId, slots] of this.timeSlotsByField()) {
      const index = slots.findIndex((slot) => new Date(slot.startTime).getTime() >= start);
      if (index >= 0) indexes.set(fieldId, index);
    }
    return indexes;
  });

  /** Minutes being typed for the break, while editing it. */
  protected readonly breakDraft = signal<string | null>(null);
  protected readonly savingBreak = signal(false);

  protected editBreak(): void {
    const pause = this.phaseBreak();
    if (!pause) return;
    this.breakDraft.set(String(pause.minutes));
    // Tapped from a field's marker, far down: bring the editor into view.
    setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>('.schedule-page__break-edit input');
      input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      input?.focus({ preventScroll: true });
    });
  }

  /**
   * New break length: every not-yet-played knockout (of every category --
   * they take turns on the same fields) moves by the difference.
   */
  protected async saveBreak(): Promise<void> {
    const organizationId = this.organization()?.id;
    const pause = this.phaseBreak();
    const minutes = Number(this.breakDraft());
    if (!organizationId || !pause || this.savingBreak()) return;
    if (!Number.isInteger(minutes) || minutes < 0) {
      this.errorMessage.set('admin.schedule.errors.breakInvalid');
      return;
    }
    const delta = minutes - pause.minutes;
    if (delta === 0) {
      this.breakDraft.set(null);
      return;
    }
    if (Math.abs(delta) > 720) {
      this.errorMessage.set('admin.schedule.errors.breakInvalid');
      return;
    }
    this.errorMessage.set(null);
    this.savingBreak.set(true);
    try {
      await this.scheduleService.shiftTournament(organizationId, this.tournamentId, delta, {
        knockoutsOnly: true,
      });
      this.breakDraft.set(null);
    } catch (error) {
      this.errorMessage.set(
        error instanceof HttpErrorResponse && error.status === 409
          ? 'admin.schedule.errors.breakConflict'
          : 'admin.schedule.errors.shiftGeneric',
      );
    } finally {
      await this.loadMatches();
      await this.loadTimeSlots();
      this.savingBreak.set(false);
    }
  }

  protected formatClock(time: string | null): string {
    return time
      ? new Date(time).toLocaleTimeString(this.languageService.language(), {
          hour: '2-digit',
          minute: '2-digit',
        })
      : '';
  }

  protected formatSlotTime(startTime: string): string {
    return new Date(startTime).toLocaleString(this.languageService.language(), {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  }

  protected slotClock(slot: TimeSlot): string {
    return this.formatSlotTime(slot.startTime);
  }

  protected slotTimeLabel(slot: TimeSlot): string {
    return slot.label
      ? `${this.formatSlotTime(slot.startTime)}, ${slot.label}`
      : this.formatSlotTime(slot.startTime);
  }

  // "Poules · 1/4" / "LDC · 1/4" -- the grid groups cards by field/time, not
  // by phase or round, so with several knockout tiers shown together (or
  // even just poules vs. élimination directe) the card itself needs to say
  // which phase it belongs to, not just which round.
  protected logoUrl(url: string | null | undefined): string | null {
    return this.assetUrl.resolve(url);
  }

  protected roundDisplay(match: Match): string {
    // LanguageService.language() is typed Signal<string> (it aliases
    // TranslocoService.activeLang directly, see language.service.ts) --
    // narrowed here since the app only ever sets it to one of the 6
    // RoundLabelLang-compatible codes (LanguageService.setLanguage only
    // accepts LanguageCode, same 6 values).
    const lang = this.languageService.language() as RoundLabelLang;
    const phase = this.phaseForMatch(match);
    if (!phase) {
      return this.transloco.translate('admin.schedule.round', { round: match.round }, lang);
    }
    const label = `${phase.name} · ${matchRoundLabel(phase, match, 'compact', lang)}`;
    if (!this.showingAll()) return label;
    // « Tous »: which category (division) the match belongs to.
    const scope = this.scopes().find(
      (item) =>
        item.categoryId === phase.categoryId &&
        (!this.divisionsSeparated() || item.divisionId === (phase.divisionId ?? null)),
    );
    return scope ? `${this.scopeLabel(scope)} · ${label}` : label;
  }

  // Resolved from the match itself (not the current filter) -- needed as-is
  // for 'ALL', where matches from several phases are shown together.
  private phaseForMatch(match: Match): CompetitionPhase | undefined {
    if (match.knockoutBracketId) {
      return this.knockoutPhases().find(
        (phase) => phase.knockoutBracket?.id === match.knockoutBracketId,
      );
    }
    return (
      this.phases().find((phase) => phase.groups.some((group) => group.id === match.groupId)) ??
      this.groupStagePhase() ??
      undefined
    );
  }

  protected officialLabel(official: MatchOfficial): string {
    if (official.referee) {
      return `${official.referee.firstName} ${official.referee.lastName}`;
    }
    return official.refereeingTeam?.name ?? '';
  }

  protected availableReferees(match: Match): Referee[] {
    const assignedIds = new Set(
      match.officials.map((official) => official.referee?.id).filter((id) => id !== undefined),
    );
    return this.referees().filter((referee) => !assignedIds.has(referee.id));
  }

  protected refereeOptions(match: Match): SelectOption[] {
    return [
      {
        value: '',
        label: this.transloco.translate(
          'admin.schedule.addRefereeOption',
          {},
          this.languageService.language(),
        ),
      },
      ...this.availableReferees(match).map((referee) => ({
        value: referee.id,
        label: `${referee.firstName} ${referee.lastName}`,
      })),
    ];
  }

  protected availableRefereeingTeams(match: Match): Team[] {
    const assignedIds = new Set(
      match.officials
        .map((official) => official.refereeingTeam?.id)
        .filter((id) => id !== undefined),
    );
    const excludedIds = new Set([match.homeTeam?.id, match.awayTeam?.id]);
    // « Tous »: the teams of the match's own category.
    const categoryId = this.showingAll() ? this.phaseForMatch(match)?.categoryId : undefined;
    return this.teams().filter(
      (team) =>
        !assignedIds.has(team.id) &&
        !excludedIds.has(team.id) &&
        (!categoryId || team.categoryId === categoryId),
    );
  }

  protected refereeingTeamOptions(match: Match): SelectOption[] {
    return [
      {
        value: '',
        label: this.transloco.translate(
          'admin.schedule.addRefereeingTeamOption',
          {},
          this.languageService.language(),
        ),
      },
      ...this.availableRefereeingTeams(match).map((team) => ({ value: team.id, label: team.name })),
    ];
  }

  protected onMatchDragStart(matchId: string, event: DragEvent): void {
    this.draggedMatchId.set(matchId);
    this.draggedSlotId.set(null);
    event.dataTransfer?.setData('text/plain', matchId);
  }

  // ---- Drag & drop with reflow: the line shows where it lands, the
  // following slots shift on both columns once dropped. ----
  protected readonly draggedSlotId = signal<string | null>(null);
  protected readonly dropTarget = signal<{ fieldId: string; index: number } | null>(null);

  protected onSlotDragStart(slotId: string, event: DragEvent): void {
    this.draggedMatchId.set(null);
    this.draggedSlotId.set(slotId);
    event.dataTransfer?.setData('text/plain', slotId);
  }

  protected onDragEnd(): void {
    this.dropTarget.set(null);
    this.draggedMatchId.set(null);
    this.draggedSlotId.set(null);
  }

  // Slot being dragged (a match drags its own slot), to fade it and to
  // compute where the rest of its column goes.
  protected readonly draggedSlot = computed(() => {
    const slotId =
      this.draggedSlotId() ??
      this.matches().find((match) => match.id === this.draggedMatchId())?.timeSlot?.id ??
      null;
    if (!slotId) {
      return null;
    }
    for (const [fieldId, slots] of this.timeSlotsByField()) {
      const index = slots.findIndex((slot) => slot.id === slotId);
      if (index >= 0) {
        return { fieldId, index, slot: slots[index] };
      }
    }
    return null;
  });

  // Position in the target column once the dragged slot has left it (what the API expects).
  private dropIndex(target: { fieldId: string; index: number }): number {
    const dragged = this.draggedSlot();
    return dragged && dragged.fieldId === target.fieldId && dragged.index < target.index
      ? target.index - 1
      : target.index;
  }

  // Time the dropped match / slot will start at, shown in the placeholder.
  protected readonly dropPreviewTime = computed(() => {
    const target = this.dropTarget();
    if (!target) {
      return null;
    }
    const dragged = this.draggedSlot();
    const lengthMs = dragged
      ? new Date(dragged.slot.endTime).getTime() - new Date(dragged.slot.startTime).getTime()
      : 0;
    // A whole slot (match + pause), like the API: fields stay on the same times.
    const step = lengthMs + scheduleRotationGapMs(this.timeSlotsByField().values(), lengthMs);
    const column = (this.timeSlotsByField().get(target.fieldId) ?? [])
      .filter((slot) => slot.id !== dragged?.slot.id)
      .map((slot) => {
        const start = new Date(slot.startTime).getTime();
        // Same column: what came after the dragged slot moves up.
        const moved =
          dragged?.fieldId === target.fieldId &&
          start >= new Date(dragged.slot.startTime).getTime();
        return {
          start: start - (moved ? step : 0),
          end: new Date(slot.endTime).getTime() - (moved ? step : 0),
        };
      });
    const index = this.dropIndex(target);
    const start =
      column.length === 0
        ? dragged
          ? new Date(dragged.slot.startTime).getTime()
          : null
        : index < column.length
          ? column[index].start
          : column[column.length - 1].end + step - lengthMs;
    return start === null ? null : this.formatClock(new Date(start).toISOString());
  });

  // Above or below the hovered slot, from the pointer's height.
  protected onSlotDragOverAt(fieldId: string, index: number, event: DragEvent): void {
    if (!this.draggedMatchId() && !this.draggedSlotId()) {
      return;
    }
    event.preventDefault();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    const target = { fieldId, index: index + (after ? 1 : 0) };
    const current = this.dropTarget();
    if (current?.fieldId !== target.fieldId || current.index !== target.index) {
      this.dropTarget.set(target);
    }
  }

  // Lets the drop happen anywhere in the column (the placeholder included).
  protected onColumnDragOver(event: DragEvent): void {
    if (this.draggedMatchId() || this.draggedSlotId()) {
      event.preventDefault();
    }
  }

  protected onColumnEndDragOver(fieldId: string, event: DragEvent): void {
    if (!this.draggedMatchId() && !this.draggedSlotId()) {
      return;
    }
    event.preventDefault();
    const index = (this.timeSlotsByField().get(fieldId) ?? []).length;
    const current = this.dropTarget();
    if (current?.fieldId !== fieldId || current.index !== index) {
      this.dropTarget.set({ fieldId, index });
    }
  }

  protected async onColumnDrop(event: DragEvent): Promise<void> {
    event.preventDefault();
    const target = this.dropTarget();
    const matchId = this.draggedMatchId();
    const slotId = this.draggedSlotId();
    const index = target ? this.dropIndex(target) : 0;
    this.dropTarget.set(null);
    this.draggedMatchId.set(null);
    this.draggedSlotId.set(null);
    const organizationId = this.organization()?.id;
    if (!target || !organizationId || (!matchId && !slotId)) {
      return;
    }
    this.errorMessage.set(null);
    try {
      await this.timeSlotsService.moveWithReflow(organizationId, this.tournamentId, {
        ...(slotId ? { timeSlotId: slotId } : { matchId: matchId! }),
        fieldId: target.fieldId,
        index,
        minutes: Number(this.matchDurationMinutes()) || undefined,
      });
      await Promise.all([this.loadTimeSlots(), this.loadMatches()]);
    } catch (error) {
      this.errorMessage.set(this.apiMessage(error) ?? 'admin.schedule.errors.moveMatchGeneric');
    }
  }

  // The API's own sentence (it names the team) when it sends one.
  private apiMessage(error: unknown): string | null {
    const message =
      error instanceof HttpErrorResponse
        ? (error.error as { message?: unknown } | null)?.message
        : null;
    return typeof message === 'string' ? message : null;
  }

  // Tap #1: select a match (or deselect it if it's already selected).
  protected onMatchTap(matchId: string): void {
    this.selectedMatchId.update((current) => (current === matchId ? null : matchId));
  }

  // Tap #2: place the selected match into this empty slot. No-op if nothing
  // is selected (a plain tap on an empty slot, not part of a move) --
  // matchBySlotId().has(timeSlotId) is checked in the template via
  // schedule-page__slot--target, this only guards against the async gap
  // between taps.
  protected async onSlotTap(timeSlotId: string): Promise<void> {
    const matchId = this.selectedMatchId();
    if (!matchId) {
      return;
    }
    this.selectedMatchId.set(null);
    await this.moveMatchToSlot(matchId, timeSlotId);
  }

  private async moveMatchToSlot(matchId: string, timeSlotId: string | null): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    this.errorMessage.set(null);
    try {
      const updated = await this.scheduleService.moveMatch(
        organizationId,
        this.tournamentId,
        matchId,
        timeSlotId,
      );
      this.matches.update((matches) =>
        matches.map((match) => (match.id === matchId ? updated : match)),
      );
    } catch (error) {
      this.errorMessage.set(
        error instanceof HttpErrorResponse && error.status === 409
          ? (this.apiMessage(error) ?? 'admin.schedule.errors.slotUnavailable')
          : 'admin.schedule.errors.moveMatchGeneric',
      );
    }
  }

  protected onAddReferee(matchId: string, refereeId: string): void {
    if (refereeId) {
      void this.addOfficial(matchId, { refereeId });
    }
  }

  protected onAddRefereeingTeam(matchId: string, refereeingTeamId: string): void {
    if (refereeingTeamId) {
      void this.addOfficial(matchId, { refereeingTeamId });
    }
  }

  private async addOfficial(
    matchId: string,
    payload: { refereeId?: string; refereeingTeamId?: string },
  ): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    this.errorMessage.set(null);
    try {
      const updated = await this.scheduleService.addOfficial(
        organizationId,
        this.tournamentId,
        matchId,
        payload,
      );
      this.matches.update((matches) =>
        matches.map((match) => (match.id === matchId ? updated : match)),
      );
    } catch (error) {
      this.errorMessage.set(
        error instanceof HttpErrorResponse && error.status === 409
          ? 'admin.schedule.errors.officialConflict'
          : 'admin.schedule.errors.addOfficialGeneric',
      );
    }
  }

  protected async onRemoveOfficial(officialId: string, matchId: string): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    this.errorMessage.set(null);
    try {
      await this.scheduleService.removeOfficial(organizationId, this.tournamentId, officialId);
      this.matches.update((matches) =>
        matches.map((match) =>
          match.id === matchId
            ? {
                ...match,
                officials: match.officials.filter((official) => official.id !== officialId),
              }
            : match,
        ),
      );
    } catch {
      this.errorMessage.set('admin.schedule.errors.removeOfficial');
    }
  }

  protected draftFor(fieldId: string): TimeSlotDraft {
    return (
      this.newSlotDrafts().get(fieldId) ?? {
        minutes: this.matchDurationMinutes() || '30',
        label: '',
      }
    );
  }

  // Right after the field's last slot; on an empty field, at the earliest
  // slot of the others (or now).
  private nextSlotStart(fieldId: string): Date {
    const own = this.timeSlotsByField().get(fieldId) ?? [];
    if (own.length > 0) {
      return new Date(own[own.length - 1].endTime);
    }
    const starts = [...this.timeSlotsByField().values()]
      .flat()
      .map((slot) => slot.startTime)
      .sort();
    return starts.length > 0 ? new Date(starts[0]) : new Date();
  }

  protected onSlotDraftChange(fieldId: string, key: keyof TimeSlotDraft, value: string): void {
    this.newSlotDrafts.update((drafts) => {
      const next = new Map(drafts);
      next.set(fieldId, { ...this.draftFor(fieldId), [key]: value });
      return next;
    });
  }

  protected async addTimeSlot(fieldId: string): Promise<void> {
    const organizationId = this.organization()?.id;
    const minutes = Math.round(Number(this.draftFor(fieldId).minutes));
    if (!organizationId || !Number.isFinite(minutes) || minutes <= 0) {
      return;
    }
    const start = this.nextSlotStart(fieldId);
    this.errorMessage.set(null);
    try {
      const slot = await this.timeSlotsService.createTimeSlot(
        organizationId,
        this.tournamentId,
        fieldId,
        {
          startTime: start.toISOString(),
          endTime: new Date(start.getTime() + minutes * 60_000).toISOString(),
          label: this.draftFor(fieldId).label.trim() || undefined,
        },
      );
      this.timeSlotsByField.update((map) => {
        const next = new Map(map);
        next.set(
          fieldId,
          [...(next.get(fieldId) ?? []), slot].sort((a, b) =>
            a.startTime.localeCompare(b.startTime),
          ),
        );
        return next;
      });
      this.onSlotDraftChange(fieldId, 'label', '');
    } catch (error) {
      this.errorMessage.set(
        error instanceof HttpErrorResponse && error.status === 409
          ? 'admin.schedule.errors.slotOverlap'
          : 'admin.schedule.errors.createSlotGeneric',
      );
    }
  }

  protected async deleteTimeSlot(fieldId: string, timeSlotId: string): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    this.errorMessage.set(null);
    try {
      await this.timeSlotsService.deleteTimeSlot(organizationId, this.tournamentId, timeSlotId);
      this.timeSlotsByField.update((map) => {
        const next = new Map(map);
        next.set(
          fieldId,
          (next.get(fieldId) ?? []).filter((slot) => slot.id !== timeSlotId),
        );
        return next;
      });
    } catch {
      this.errorMessage.set('admin.schedule.errors.deleteSlot');
    }
  }
}
