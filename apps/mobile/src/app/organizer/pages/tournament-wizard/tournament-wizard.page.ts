import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import {
  IonContent,
  IonFooter,
  IonHeader,
  IonTitle,
  IonToolbar,
  NavController,
} from '@ionic/angular/standalone';
import {
  AddressSearchService,
  AssetUrlService,
  ClubSearchService,
  clubDirectorySport,
  ClubSuggestion,
  PublicApiService,
} from 'api-client';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AutocompleteField, Button, Logo, Select, SelectOption, TextField } from 'design-system';
import {
  PublicSport,
  PublicTheme,
  matchRoundLabel,
  RECOMMENDED_HEADER_BACKGROUND,
  defaultGameFormat,
  gameFormatsFor,
  headerBackgroundPresetsFor,
  HeaderBackgroundPreset,
  headerBackgroundPresetOf,
  headerBackgroundPresetUrl,
} from 'shared-models';
import {
  CompetitionPhase,
  Match,
  OrganizerRegistration,
  RegistrationSettings,
  RoundLabelLang,
  matchRoundLabel as boardRoundLabel,
} from 'shared-models';
import { OrganizerAuthService } from '../../core/auth.service';
import { OrganizerScheduleService, ScheduleSlot } from '../../core/schedule.service';
import { Clipboard } from '@capacitor/clipboard';
import { IapCancelledError, IapService } from '../../core/iap.service';
import {
  OrganizerPhase,
  OrganizerCategory,
  OrganizerDivision,
  IapProductId,
  PublicationQuote,
  TournamentStatus,
  WizardStructureFormat,
} from '../../core/models';
import {
  LaunchPromoStatus,
  OrganizationSubscriptionStatus,
  OrganizerOrganizationsService,
} from '../../core/organizations.service';
import { OrganizerStructureService } from '../../core/structure.service';
import {
  MatchSummary,
  StructurePresetOptions,
  TournamentCreationService,
} from '../../core/tournament-creation.service';
import { PresetTierDraft, poolsKnockoutPresetError } from '../../core/structure-preset';
import { assignPastedNames, isPlaceholderTeamName } from '../../core/placeholder-teams';
import { OrganizerTeamsService } from '../../core/teams.service';
import { OrganizerTournamentsService } from '../../core/tournaments.service';
import { environment } from '../../../../environments/environment';
import {
  isAndroidNative,
  isIosNative,
  storeBillingAvailable,
} from '../../../core/native-platform.util';
import { showErrorsInSnackbar } from '../../../core/error-snackbar';
import { SnackbarService } from '../../../core/snackbar.service';

const CLUB_SEARCH_STORAGE_KEY = 'ta.teamClubSearch';
/** The Calendrier select's « Tous » option: the whole event. */
const CALENDAR_ALL = '__all__';
// Infos step's sport tiles.
const SPORT_EMOJI: Record<string, string> = {
  Football: '⚽',
  Futsal: '🥅',
  Basketball: '🏀',
  Volleyball: '🏐',
  Handball: '🤾',
  Rugby: '🏉',
  Tennis: '🎾',
  Padel: '🎾',
  Badminton: '🏸',
  Esport: '🎮',
};

/**
 * A team of the "Équipes" step. id is null for a create-mode entry not yet
 * committed to the API (see submitTeams(), still batched at "Suivant"
 * there) and always set in edit mode, where add/remove act immediately.
 * logoUrl is the team logo, or before creation the picked club's crest.
 */
interface WizardTeam {
  id: string | null;
  name: string;
  externalClubId?: string | null;
  logoUrl?: string | null;
  categoryId?: string;
  divisionId?: string | null;
}

interface WizardDivisionDraft extends Partial<OrganizerDivision> {
  localKey: string;
  name: string;
}
interface WizardCategoryDraft extends Omit<Partial<OrganizerCategory>, 'divisions'> {
  localKey: string;
  name: string;
  divisions: WizardDivisionDraft[];
}

/** Club search is on unless the organizer turned it off (remembered per device). */
function readClubSearchPreference(): boolean {
  try {
    return localStorage.getItem(CLUB_SEARCH_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

type WizardStep = 1 | 2 | 3 | 4 | 5 | 'done';

// Matches apps/api's Tournament.theme column default (Prisma schema) --
// never sent at creation time, see submitInfos()'s own comment on why.
const DEFAULT_THEME: PublicTheme = 'INK_SIGNAL';

// 5-step creation wizard (Infos / Équipes / Structure / Calendrier /
// Publication) + a final confirmation state, matching the approved mockup
// (adaptive-leaping-elephant.md, Étape 0) 1:1 in structure: one screen, a
// rail stepper (see the template), a scrollable step body, a pinned
// back/next footer. Each step commits its own data to the API as the
// organizer advances (not all at once at the end) -- see nextStep() --
// mirroring how the mockup's own state (teams/format/poolCount/qualCount)
// only turns into anything real once you leave a step, and matching this
// app's PR 1 pattern of always leaving the organizer on a real, reloadable
// resource rather than losing work on a mid-wizard app close.
//
// The wizard's steps are a deliberately narrowed "fast path" onto a richer
// real domain model (venues/fields, multi-tier brackets -- see
// tournament-creation.service.ts's own comment): category/division setup is
// surfaced in Infos while venues and fields remain implicit.
//
// Also doubles as the edit-mode entry point for an EXISTING tournament
// (route 'organizer/tournaments/:id/edit', see app.routes.ts) instead of a
// second, parallel screen -- mode() (derived from the route's 'id' param)
// governs the few places create and edit genuinely diverge:
// - Infos/Équipes act immediately (PATCH/POST/DELETE per keystroke or tap)
//   instead of queuing everything up for one create-time submit.
// - Structure/Calendrier become read-only summaries once real data already
//   exists (StructurePresetsService.create, apps/api, refuses to run again
//   on a non-empty category -- there's no "re-generate" to offer here).
// - Publication reflects and acts on the tournament's real current status
//   (Publier/Dépublier/Republier) instead of always being a first publish.
// - The rail becomes directly clickable (all data is already loaded, no
//   reason to force a linear walk to reach e.g. step 5 to just publish).
/** A publication step that failed, with the i18n key naming which one -- the Publication step used to collapse them all into one generic message, which made a failing payment impossible to diagnose from a phone. */
class PublishStageError extends Error {
  constructor(
    readonly key: string,
    readonly origin: unknown,
  ) {
    super(key);
  }
}

type PublicationTierCode = 'FREE' | 'STANDARD' | 'LARGE';

/** Body of the API's 403 PUBLICATION_TIER_EXCEEDED (TournamentsService.assertTeamAdditionAllowed). */
interface PublicationTierExceeded {
  code: 'PUBLICATION_TIER_EXCEEDED';
  currentTier: PublicationTierCode;
  requiredTier: PublicationTierCode;
  upgradeAmountCents: number;
  currency: string;
}

function publicationTierExceeded(error: unknown): PublicationTierExceeded | null {
  const body = (error as { status?: number; error?: { code?: unknown } } | null) ?? null;
  return body?.status === 403 && body.error?.code === 'PUBLICATION_TIER_EXCEEDED'
    ? (body.error as PublicationTierExceeded)
    : null;
}

/** Short technical hint (HTTP status or store error code + message) shown under a publication or purchase error. */
function describeError(error: unknown): string {
  const value = error as {
    status?: number;
    code?: unknown;
    error?: { message?: unknown };
    message?: unknown;
  };
  const serverMessage = value.error?.message;
  const message =
    typeof serverMessage === 'string'
      ? serverMessage
      : Array.isArray(serverMessage)
        ? serverMessage.join(', ')
        : typeof value.message === 'string'
          ? value.message
          : '';
  // RevenueCat/StoreKit rejections carry a numeric-string `code` (PURCHASES_ERROR_CODE).
  const code = typeof value.code === 'string' || typeof value.code === 'number' ? value.code : '';
  return [value.status ? 'HTTP ' + value.status : code ? 'code ' + code : '', message]
    .filter(Boolean)
    .join(' · ')
    .slice(0, 200);
}

import { AGE_CATEGORIES, gameFormatLabel, scheduleRotationGapMs } from 'shared-models';
/** Play Store package (capacitor.config.ts appId), for Play's subscription-management link. */
const ANDROID_PACKAGE_NAME = 'com.arenapulse.mobile';

@Component({
  selector: 'app-organizer-tournament-wizard-page',
  imports: [
    Logo,
    AutocompleteField,
    Button,
    DatePipe,
    NgTemplateOutlet,
    IonContent,
    IonFooter,
    IonHeader,
    IonTitle,
    IonToolbar,
    Select,
    TextField,
    TranslocoPipe,
  ],
  templateUrl: './tournament-wizard.page.html',
  // The category chips have their own sheet (component style budget).
  styleUrls: ['./tournament-wizard.page.scss', './tournament-wizard-categories.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OrganizerTournamentWizardPage {
  private readonly auth = inject(OrganizerAuthService);
  private readonly tournamentsApi = inject(OrganizerTournamentsService);
  private readonly teamsApi = inject(OrganizerTeamsService);
  private readonly creationApi = inject(TournamentCreationService);
  private readonly structureApi = inject(OrganizerStructureService);
  private readonly snackbar = inject(SnackbarService);
  private readonly scheduleApi = inject(OrganizerScheduleService);
  private readonly organizationsApi = inject(OrganizerOrganizationsService);
  private readonly publicApi = inject(PublicApiService);
  private readonly assetUrl = inject(AssetUrlService);
  private readonly iap = inject(IapService);
  private readonly transloco = inject(TranslocoService);
  private readonly navController = inject(NavController);
  private readonly router = inject(Router);
  private readonly http = inject(HttpClient);
  private readonly route = inject(ActivatedRoute);

  protected readonly mode = signal<'create' | 'edit'>('create');
  // True only while the initial edit-mode preload is in flight -- distinct
  // from submitting() (a per-action spinner for both modes), this guards
  // the whole step content from rendering (and the rail from being tapped)
  // before there's anything real to show.
  protected readonly initializing = signal(false);
  protected readonly currentStatus = signal<TournamentStatus>('DRAFT');
  // Non-null once loadForEdit finds a real (non-seed) phase already on the
  // category -- StructurePresetsService.create (apps/api) refuses to run
  // again once that's true, so the Structure step switches to a read-only
  // summary instead of re-offering the format picker.
  protected readonly structureSummary = signal<string | null>(null);
  private readonly structureSummariesByScope = new Map<string, string | null>();
  private readonly structureDraftsByScope = new Map<
    string,
    {
      format: WizardStructureFormat;
      poolCount: string;
      qualifiersPerPool: string;
      multiTier: boolean;
      tiers: PresetTierDraft[];
      bestOfPositionEnabled: boolean;
      bestPosition: string;
      bestCount: string;
    }
  >();
  private readonly groupPhaseIdsByScope = new Map<string, string | null>();

  protected readonly step = signal<WizardStep>(1);
  // Rail-comparison helper: the rail (1..5 dots) never renders once step()
  // is 'done' (see the template's own guard), but step() is still typed as
  // the full WizardStep union wherever it's read -- this keeps the rail's
  // arithmetic (n < stepNumber(), etc.) on a plain number instead of
  // fighting that union at every comparison.
  protected readonly stepNumber = computed(() => {
    const current = this.step();
    return current === 'done' ? 5 : current;
  });
  protected readonly submitting = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly errorDetail = signal<string | null>(null);
  // Anomalies show in the red snackbar, not inline (see showErrorsInSnackbar).
  private readonly errorSnackbar = showErrorsInSnackbar(this.errorMessage, {
    detail: this.errorDetail,
  });

  // ---- Step 1: Infos ----
  protected readonly sports = signal<PublicSport[]>([]);
  protected readonly name = signal('');
  protected readonly sportId = signal('');
  protected readonly isOnline = signal(false);
  protected readonly divisionsAsSeparateCompetitions = signal(false);
  protected readonly categoryDrafts = signal<WizardCategoryDraft[]>([]);
  protected readonly selectedCompetitionKey = signal('');
  /** Categories that still have teams without a division. */
  private readonly categoriesWithUnassignedTeams = signal<ReadonlySet<string>>(new Set());

  private async refreshUnassignedTeams(): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    if (!organizationId || !tournamentId || !this.divisionsAsSeparateCompetitions()) return;
    const withDivisions = this.categoryDrafts().filter(
      (category) => category.id && category.divisions.length,
    );
    const found = await Promise.all(
      withDivisions.map(async (category) =>
        (await this.teamsApi.listTeams(organizationId, tournamentId, category.id!, null)).length
          ? category.id!
          : null,
      ),
    );
    this.categoriesWithUnassignedTeams.set(
      new Set(found.filter((id): id is string => id !== null)),
    );
  }
  protected readonly competitionOptions = computed<SelectOption[]>(() => {
    const options: SelectOption[] = [];
    for (const category of this.categoryDrafts()) {
      if (this.divisionsAsSeparateCompetitions() && category.divisions.length) {
        // « Sans division » only while some of its teams have no division.
        if (category.id && this.categoriesWithUnassignedTeams().has(category.id))
          options.push({ value: `${category.id}|none`, label: `${category.name} · —` });
        for (const division of category.divisions)
          if (category.id && division.id)
            options.push({
              value: `${category.id}|${division.id}`,
              label: `${category.name} · ${division.name}`,
            });
      } else if (category.id) options.push({ value: `${category.id}|none`, label: category.name });
    }
    return options;
  });
  protected readonly selectedCompetition = computed(() => {
    const [categoryId, divisionKey] = this.selectedCompetitionKey().split('|');
    const category = this.categoryDrafts().find((item) => item.id === categoryId);
    const division = category?.divisions.find((item) => item.id === divisionKey);
    return category ? { categoryId, divisionId: division?.id ?? null } : null;
  });
  protected readonly teamDivisionOptions = computed<SelectOption[]>(() => [
    { value: '', label: '—' },
    ...(
      this.categoryDrafts().find(
        (category) => category.id === this.selectedCompetition()?.categoryId,
      )?.divisions ?? []
    )
      .filter((division) => division.id)
      .map((division) => ({ value: division.id!, label: division.name })),
  ]);
  protected readonly newTeamDivisionId = signal('');
  protected readonly venueName = signal('');
  // Full address of the picked search suggestion (saved as Venue.address),
  // dropped as soon as the name is retyped by hand.
  protected readonly venueAddress = signal<string | null>(null);
  protected readonly venueSearch = inject(AddressSearchService).autocomplete(() =>
    this.transloco.getActiveLang(),
  );
  // Tournament day (yyyy-mm-dd), shown in the public header. Also the
  // Calendrier step's default first-match day.
  protected readonly startDate = signal(tomorrowIsoDate());
  protected readonly theme = signal<PublicTheme>(DEFAULT_THEME);
  protected readonly themes: PublicTheme[] = [
    'INK_SIGNAL',
    'PULSE_EMBER',
    'NEON_COURT',
    'FRESH_PITCH',
    'CRIMSON_CHARGE',
  ];
  protected readonly logoFile = signal<File | null>(null);
  // What the Logo field shows: the picked file, else the organizing club's
  // crest (it becomes the tournament logo, see TournamentsService).
  private readonly logoFileUrl = signal<string | null>(null);
  protected readonly organizerClubLogo = signal<string | null>(null);
  protected readonly logoPreview = computed(() => this.logoFileUrl() ?? this.organizerClubLogo());
  // Pre-registrations waiting for a decision (Équipes step + rail badge).
  protected readonly pendingRegistrations = signal<OrganizerRegistration[]>([]);
  protected readonly registrationBusy = signal(false);

  // Header background: one of the ready-made presets, or "other" with an
  // uploaded photo (premium, best-effort like the logo). headerBackgroundSaved
  // is what the server has, so an untouched choice isn't re-sent.
  // The selected theme's matching preset comes first, flagged "Recommandé".
  protected readonly headerBackgroundPresets = computed(() =>
    headerBackgroundPresetsFor(this.theme()),
  );
  protected readonly recommendedHeaderBackground = computed(
    () => RECOMMENDED_HEADER_BACKGROUND[this.theme()],
  );
  protected readonly headerBackgroundPresetUrl = headerBackgroundPresetUrl;
  protected readonly headerBackgroundChoice = signal<HeaderBackgroundPreset | 'other' | null>(null);
  protected readonly headerBackgroundFile = signal<File | null>(null);
  private headerBackgroundSaved: HeaderBackgroundPreset | 'other' | null = null;

  private tournamentId: string | null = null;
  // Edit mode: the end date already saved (web form only) -- pushed along
  // when the new start date would land after it.
  private loadedEndDate: string | null = null;
  private existingVenue: { id: string; name: string; address: string | null } | null = null;
  private organizationId: string | null = null;
  private categoryId: string | null = null;
  private teamScopeRequestGeneration = 0;
  private readonly queuedTeamsByScope = new Map<string, WizardTeam[]>();
  private localDraftKey = 0;

  // ---- Step 2: Équipes ----
  protected readonly teamInput = signal('');
  // See WizardTeam -- add/remove: addTeam()/removeTeam().
  protected readonly teams = signal<WizardTeam[]>([]);
  // Inline rename in the teams table (one row at a time).
  protected readonly editingTeamIndex = signal<number | null>(null);
  protected readonly editTeamName = signal('');
  protected readonly editTeamDivisionId = signal('');
  // Club search (sports with a club directory, see clubDirectorySport),
  // same as apps/web's team-list.page: the name field becomes an
  // autocomplete over that sport's clubs, picking a club links it
  // (externalClubId) and its crest becomes the team logo. Retyping the name
  // drops the link.
  private readonly sportName = computed(
    () => this.sports().find((s) => s.id === this.sportId())?.name ?? '',
  );
  private readonly clubSport = computed(() => clubDirectorySport(this.sportName()));
  // Game format, required: the sport's list (plus a format typed freely
  // before the list existed, when editing such a tournament).
  protected readonly gameFormat = signal('');
  protected readonly gameFormatOptions = computed<SelectOption[]>(() => {
    const formats = [...gameFormatsFor(this.sportName())];
    if (this.gameFormat() && !formats.includes(this.gameFormat())) {
      formats.unshift(this.gameFormat());
    }
    return formats.map((format) => ({
      value: format,
      label: gameFormatLabel(format, this.sportName(), this.transloco.getActiveLang()),
    }));
  });
  protected readonly clubSearch = inject(ClubSearchService).autocomplete(
    () => this.clubSport() ?? 'football',
  );
  protected readonly clubSearchAvailable = computed(() => this.clubSport() !== null);

  // "Organisé par un club de <sport>" (Infos step): the organizer picks
  // their club, whose crest becomes the tournament logo (apps/api).
  protected readonly organizerSportLabel = computed(() => this.sportName().toLowerCase());
  protected readonly organizerByClub = signal(true);
  protected readonly organizerClubId = signal('');
  protected readonly organizerClubLabel = signal('');
  protected readonly organizerClubQuery = signal('');
  protected readonly organizerClubSearch = inject(ClubSearchService).autocomplete(
    () => this.clubSport() ?? 'football',
  );
  protected readonly organizerClubSuggestions = computed(() =>
    this.organizerClubSearch.suggestions().map((club) => ({
      label: club.name,
      detail: this.clubLocation(club),
      imageUrl: this.assetUrl.resolve(club.logoUrl),
    })),
  );
  protected readonly useClubSearch = signal(readClubSearchPreference());
  protected readonly clubSuggestions = computed(() =>
    this.clubSearch.suggestions().map((club) => ({
      label: club.name,
      detail: this.clubLocation(club),
      imageUrl: this.assetUrl.resolve(club.logoUrl),
    })),
  );
  protected readonly teamClubId = signal('');
  // Crest of the picked club, shown in the table before the team exists.
  private readonly teamClubLogo = signal<string | null>(null);

  // ---- Step 3: Structure ----
  protected readonly format = signal<WizardStructureFormat>('pools-knockout');
  protected readonly poolCount = signal('4');
  protected readonly qualifiersPerPool = signal('2');
  // « Qualifier vers plusieurs compétitions »: one bracket per tier (Or, Argent...).
  protected readonly multiTier = signal(false);
  protected readonly tiers = signal<PresetTierDraft[]>([]);
  // « Inclure les meilleurs classés à une position » (e.g. the 2 best 3rds).
  protected readonly bestOfPositionEnabled = signal(false);
  protected readonly bestPosition = signal('');
  protected readonly bestCount = signal('');

  /** Why this structure can't be generated (same checks as the web), or null. */
  protected readonly structureError = computed(() => {
    if (this.format() !== 'pools-knockout') {
      return null;
    }
    return poolsKnockoutPresetError({
      teamCount: this.teams().length,
      poolCount: Number(this.poolCount()) || 0,
      tiers: this.presetTiers(),
      bestOfPosition: this.bestOfPositionEnabled()
        ? { position: Number(this.bestPosition()) || 0, count: Number(this.bestCount()) || 0 }
        : null,
      tierName: (index) => this.tierName(index),
    });
  });

  /** The tiers sent: the list when several, else the single « Qualifiés par poule ». */
  private presetTiers(): PresetTierDraft[] {
    return this.multiTier()
      ? this.tiers()
      : [{ name: '', qualifiersPerPool: this.qualifiersPerPool() }];
  }

  /** Several competitions: Champions League, Europa League, Conférence League, then « Palier 4 »... */
  protected tierName(index: number): string {
    return index < 3
      ? this.transloco.translate(`organizer.wizard.structure.competitionTierNames.${index + 1}`)
      : this.transloco.translate('organizer.wizard.structure.defaultTierNameIndexed', {
          index: index + 1,
        });
  }

  protected toggleMultiTier(): void {
    const on = !this.multiTier();
    this.multiTier.set(on);
    if (on && this.tiers().length === 0) {
      this.tiers.set([
        { name: this.tierName(0), qualifiersPerPool: this.qualifiersPerPool() },
        { name: this.tierName(1), qualifiersPerPool: '' },
      ]);
    }
  }

  protected setTier(index: number, patch: Partial<PresetTierDraft>): void {
    this.tiers.update((tiers) =>
      tiers.map((tier, i) => (i === index ? { ...tier, ...patch } : tier)),
    );
  }

  protected addTier(): void {
    this.tiers.update((tiers) => [
      ...tiers,
      { name: this.tierName(tiers.length), qualifiersPerPool: '' },
    ]);
  }

  protected removeTier(index: number): void {
    this.tiers.update((tiers) => (tiers.length > 2 ? tiers.filter((_, i) => i !== index) : tiers));
  }

  protected toggleBestOfPosition(): void {
    const on = !this.bestOfPositionEnabled();
    this.bestOfPositionEnabled.set(on);
    // Pre-filled with the first position not already qualified directly.
    if (on && !this.bestPosition()) {
      const direct = this.presetTiers().reduce(
        (sum, t) => sum + (Number(t.qualifiersPerPool) || 0),
        0,
      );
      this.bestPosition.set(String(direct + 1));
    }
  }

  // ---- Step 2: « Inscriptions possibles » (Général > Inscriptions on the web) ----
  protected readonly registrationSettings = signal<RegistrationSettings | null>(null);
  protected readonly savingRegistrations = signal(false);

  private registrationsBase(): string | null {
    return this.organizationId && this.tournamentId
      ? `${environment.apiUrl}/organizations/${this.organizationId}/tournaments/${this.tournamentId}/registrations`
      : null;
  }

  private async loadRegistrationSettings(): Promise<void> {
    const base = this.registrationsBase();
    if (!base) {
      return;
    }
    try {
      this.registrationSettings.set(
        await firstValueFrom(this.http.get<RegistrationSettings>(`${base}/settings`)),
      );
    } catch {
      this.registrationSettings.set(null);
    }
  }

  protected async toggleRegistrations(event: Event): Promise<void> {
    const base = this.registrationsBase();
    const input = event.target as HTMLInputElement;
    if (!base || this.savingRegistrations()) {
      return;
    }
    this.savingRegistrations.set(true);
    try {
      this.registrationSettings.set(
        await firstValueFrom(
          this.http.patch<RegistrationSettings>(`${base}/settings`, { open: input.checked }),
        ),
      );
    } catch {
      input.checked = !input.checked;
      this.errorMessage.set('organizer.wizard.teams.registrationsError');
    } finally {
      this.savingRegistrations.set(false);
    }
  }

  /**
   * Number of fields asked in Infos, under the venue (creation only, 2 by
   * default like the web): the Calendrier's « Terrains » starts from it, and
   * the fields are created as « Terrain 1 », « Terrain 2 »... when the
   * calendar is generated (TournamentCreationService.ensureFields).
   */
  protected readonly plannedFieldCount = signal('2');

  protected onPlannedFieldCountChange(value: string): void {
    this.plannedFieldCount.set(value);
    this.fieldCount.set(value);
  }

  // ---- Step 4: Calendrier ----
  protected readonly matches = signal<MatchSummary[] | null>(null);
  protected readonly generatingSchedule = signal(false);
  private groupPhaseId: string | null = null;
  // Generation settings -- used to be a hard-coded "tomorrow 09:00, one
  // field". Several fields now play in shared rotations (see
  // rotation-scheduling.util.ts, apps/api), so a plateau on 2-3 fields gets
  // a calendar that actually fits its morning.
  protected readonly scheduleDate = signal(tomorrowIsoDate());
  protected readonly scheduleTime = signal('09:00');
  protected readonly fieldCount = signal('2');
  protected readonly matchDurationMinutes = signal('');
  protected readonly breakDurationMinutes = signal('');
  protected readonly shiftingSchedule = signal(false);

  // ---- Step 5: Publication ----
  protected readonly isListed = signal(true);
  protected readonly checkoutOpened = signal(false);
  // Set instead of checkoutOpened when submitPublish() hits PENDING_PAYMENT
  // on the native iOS build -- see isIosNative's own comment (App Review
  // guideline 3.1.1, no in-app purchase flow other than IAP on iOS).
  protected readonly paymentBlockedOnIos = signal(false);
  // Edit mode on an already-published tournament: "Republier" pushes the
  // changes through publish() again, which charges the gap if they crossed
  // a paid tier (e.g. teams added) -- quoted up front so the organizer
  // knows before tapping. Null while loading / not applicable.
  protected readonly publicationQuote = signal<PublicationQuote | null>(null);
  protected readonly republished = signal(false);
  protected readonly isRepublish = computed(
    () => this.mode() === 'edit' && this.currentStatus() === 'PUBLISHED',
  );
  protected readonly publishedTournamentName = signal('');
  // Computed once (the platform never changes mid-session), not re-evaluated
  // per template read -- same "resolved once, plain field" style as this
  // component's IDs (organizationId/tournamentId/...).
  protected readonly isIosNative = isIosNative();
  // Organizer purchases through the store (App Store, or Google Play once its
  // RevenueCat key is set) rather than Stripe Checkout in the browser -- see
  // storeBillingAvailable().
  protected readonly storeBilling = storeBillingAvailable();
  protected readonly isAndroidNative = isAndroidNative();
  // "Plan" block, right below the payment hint -- shows the organization's
  // current subscription regardless of team count/tier, same reasoning as
  // apps/web's tournament-form.page.ts own addition right next to its
  // "Paiement de publication" section.
  protected readonly subscriptionStatus = signal<OrganizationSubscriptionStatus | null>(null);
  // Launch offer (same code as apps/web's subscription page): null while
  // loading or for a non-admin member (the endpoint is ORG_ADMIN only).
  // Code entry is Android-only -- on iOS, unlocking free publications with
  // our own code would break App Review guideline 3.1.1, so iOS only shows
  // a code redeemed on the web, plus Apple's own offer code for the -50%.
  protected readonly launchPromo = signal<LaunchPromoStatus | null>(null);
  protected readonly promoCode = signal('');
  protected readonly redeemingPromo = signal(false);
  protected readonly promoError = signal(false);
  protected readonly offerCodeOpened = signal(false);
  protected readonly launchOfferCode = IapService.LAUNCH_OFFER_CODE;
  /**
   * Launch discount on the annual subscription, applied with no code while
   * it lasts: the web (Stripe) and Google Play pick it from the API; on iOS
   * Apple applies its introductory offer by itself (storeLaunchPrices), else
   * the organizer still goes through Apple's offer-code sheet.
   */
  protected readonly launchDiscount = computed(() => {
    const status = this.subscriptionStatus();
    return status && status.status !== 'ACTIVE' ? (status.launchDiscount ?? null) : null;
  });
  /**
   * The store's own launch prices (Apple's introductory offer, Play's
   * `launch-50`), null when the store has none -- on iOS that means no
   * automatic discount (Apple's offer-code sheet then).
   */
  protected readonly storeLaunchPrices = signal<{ discounted: string; full: string } | null>(null);
  /** What the subscribe button says during the launch offer: store prices, else the web's. */
  protected readonly launchPrices = computed(() => {
    const discount = this.launchDiscount();
    if (!discount) {
      return null;
    }
    if (this.storeBilling) {
      return this.storeLaunchPrices();
    }
    const format = (cents: number) =>
      new Intl.NumberFormat(this.transloco.getActiveLang(), {
        style: 'currency',
        currency: discount.currency.toUpperCase(),
      }).format(cents / 100);
    return {
      discounted: format(discount.discountedPriceCents),
      full: format(discount.priceCents),
    };
  });
  /** Popup offering the next plan when an added team crosses the paid tier (9th, 49th team). */
  protected readonly tierModal = signal<PublicationTierExceeded | null>(null);
  /** The store's own price for the tier modal's product (iOS/Android), null until known. */
  protected readonly tierStorePrice = signal<string | null>(null);
  protected readonly tierUpgrading = signal(false);
  private readonly tierSheet = viewChild<ElementRef<HTMLElement>>('tierSheet');
  // Focus moves into the sheet when it opens (screen readers, Escape key).
  private readonly focusTierSheet = effect(() => this.tierSheet()?.nativeElement.focus());

  // ---- Step 4: Calendrier board (slots per field, "+ Créneau", drag & drop
  // with reflow -- same as the web Calendrier). Loaded whenever a calendar
  // exists (edit mode, or once generated). ----
  private readonly content = viewChild(IonContent);
  protected readonly boardFields = signal<{ id: string; name: string }[]>([]);
  protected readonly boardSlots = signal<Map<string, ScheduleSlot[]>>(new Map());
  protected readonly boardMatches = signal<Match[]>([]);
  private readonly boardPhases = signal<CompetitionPhase[]>([]);
  /** Phase id -> competition option value, to name the category under « Tous ». */
  private boardPhaseScope = new Map<string, string>();
  protected readonly slotDrafts = signal<Record<string, { minutes: string; label: string }>>({});

  protected readonly boardMatchBySlot = computed(() => {
    const map = new Map<string, Match>();
    for (const match of this.boardMatches()) {
      if (match.timeSlot) {
        map.set(match.timeSlot.id, match);
      }
    }
    return map;
  });

  private async loadBoard(): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    const categoryId = this.categoryId;
    const all = this.showingAll();
    if (!organizationId || !tournamentId || (!categoryId && !all)) {
      return;
    }
    const categoryIds = all
      ? [...new Set(this.competitionOptions().map((option) => option.value.split('|')[0]))]
      : [categoryId!];
    try {
      const [venues, phaseLists] = await Promise.all([
        this.scheduleApi.listVenues(organizationId, tournamentId),
        Promise.all(
          categoryIds.map((id) => this.scheduleApi.listPhases(organizationId, tournamentId, id)),
        ),
      ]);
      const boardScopes = new Map<string, string>();
      phaseLists.forEach((list, index) => {
        for (const phase of list) {
          const key = this.divisionsAsSeparateCompetitions()
            ? `${categoryIds[index]}|${phase.divisionId ?? 'none'}`
            : `${categoryIds[index]}|none`;
          boardScopes.set(phase.id, key);
        }
      });
      const phases = phaseLists.flat();
      const fields = venues.flatMap((venue) =>
        [...(venue.fields ?? [])]
          .sort((a, b) => a.position - b.position)
          .map((field) => ({ id: field.id, name: field.name })),
      );
      const selectedDivisionId = this.selectedCompetition()?.divisionId ?? null;
      // Pools and knockouts (a knockout's slot must not look free).
      const realPhases = phases.filter(
        (phase) =>
          !phase.isSeedPhase &&
          (all ||
            !this.divisionsAsSeparateCompetitions() ||
            phase.divisionId === selectedDivisionId),
      );
      const [slotLists, matchLists] = await Promise.all([
        Promise.all(
          fields.map((f) => this.scheduleApi.listSlots(organizationId, tournamentId, f.id)),
        ),
        Promise.all(
          realPhases.map((p) => this.scheduleApi.listMatches(organizationId, tournamentId, p.id)),
        ),
      ]);
      if (all !== this.showingAll()) return;
      this.boardFields.set(fields);
      this.boardPhaseScope = boardScopes;
      this.boardPhases.set(realPhases);
      this.boardSlots.set(
        new Map(
          fields.map((f, i) => [
            f.id,
            [...slotLists[i]].sort((a, b) => a.startTime.localeCompare(b.startTime)),
          ]),
        ),
      );
      this.boardMatches.set(matchLists.flat());
    } catch {
      // The plain list above stays usable.
    }
  }

  // Phase filter: hides the other phase's matches (free slots stay visible).
  protected readonly boardPhaseFilter = signal<'ALL' | 'GROUP_STAGE' | 'KNOCKOUT'>('ALL');
  protected readonly boardHasKnockout = computed(() =>
    this.boardPhases().some((phase) => phase.type === 'KNOCKOUT'),
  );

  protected slotShown(slot: ScheduleSlot): boolean {
    const filter = this.boardPhaseFilter();
    const match = this.boardMatchBySlot().get(slot.id);
    if (filter === 'ALL' || !match) {
      return true;
    }
    return filter === 'GROUP_STAGE' ? match.groupId !== null : match.knockoutBracketId !== null;
  }

  protected boardRound(match: Match): string {
    const lang = (this.transloco.getActiveLang() || 'fr') as RoundLabelLang;
    const phase = this.boardPhases().find((p) =>
      match.groupId
        ? p.groups.some((group) => group.id === match.groupId)
        : p.knockoutBracket?.id === match.knockoutBracketId,
    );
    if (!phase) {
      return '';
    }
    const label = boardRoundLabel(phase, match, 'compact', lang);
    const round = phase.type === 'GROUP_STAGE' ? `${phase.name} · ${label}` : label;
    if (!this.showingAll()) return round;
    const scope = this.competitionOptions().find(
      (option) => option.value === this.boardPhaseScope.get(phase.id),
    );
    return scope ? `${scope.label} · ${round}` : round;
  }

  /**
   * The break between the pools and the knockouts on the board: from the
   * end of the last pool match to the start of the first knockout. Null
   * without both, or when they overlap (categories generated apart).
   */
  protected readonly phaseBreak = computed(() => {
    let poolsEnd = 0;
    let knockoutsStart = Infinity;
    for (const match of this.boardMatches()) {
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
    for (const [fieldId, slots] of this.boardSlots()) {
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
      const input = document.querySelector<HTMLInputElement>('.wizard-page__break-edit input');
      input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      input?.focus({ preventScroll: true });
    });
  }

  /** New break length: every not-yet-played knockout (all categories share the fields) moves by the difference. */
  protected async saveBreak(): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    const pause = this.phaseBreak();
    const minutes = Number(this.breakDraft());
    if (!organizationId || !tournamentId || !pause || this.savingBreak()) return;
    const delta = minutes - pause.minutes;
    if (!Number.isInteger(minutes) || minutes < 0 || Math.abs(delta) > 720) {
      this.errorMessage.set('organizer.wizard.calendar.breakInvalid');
      return;
    }
    if (delta === 0) {
      this.breakDraft.set(null);
      return;
    }
    this.errorMessage.set(null);
    this.savingBreak.set(true);
    try {
      await this.creationApi.shiftTournament(organizationId, tournamentId, delta, {
        knockoutsOnly: true,
      });
      this.breakDraft.set(null);
      await this.loadBoard();
    } catch (error) {
      this.errorMessage.set(
        error instanceof HttpErrorResponse && error.status === 409
          ? 'organizer.wizard.calendar.breakConflict'
          : 'organizer.wizard.calendar.shiftError',
      );
    } finally {
      this.savingBreak.set(false);
    }
  }

  protected boardTeam(team: { name: string } | null, fallback: string | null): string {
    return team?.name ?? fallback ?? '?';
  }

  protected slotDraft(fieldId: string): { minutes: string; label: string } {
    const phase = this.boardPhases()[0] as
      (CompetitionPhase & { matchDurationMinutes?: number }) | undefined;
    return (
      this.slotDrafts()[fieldId] ?? {
        minutes: String(phase?.matchDurationMinutes ?? 30),
        label: '',
      }
    );
  }

  protected setSlotDraft(fieldId: string, key: 'minutes' | 'label', value: string): void {
    this.slotDrafts.update((drafts) => ({
      ...drafts,
      [fieldId]: { ...this.slotDraft(fieldId), [key]: value },
    }));
  }

  // "+ Créneau": the length (and a label), right after the field's last slot.
  protected async addSlot(fieldId: string): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    const draft = this.slotDraft(fieldId);
    const minutes = Math.round(Number(draft.minutes));
    if (!organizationId || !tournamentId || !Number.isFinite(minutes) || minutes <= 0) {
      return;
    }
    const own = this.boardSlots().get(fieldId) ?? [];
    const starts = [...this.boardSlots().values()]
      .flat()
      .map((slot) => slot.startTime)
      .sort();
    const start = own.length
      ? new Date(own[own.length - 1].endTime)
      : starts.length
        ? new Date(starts[0])
        : new Date();
    try {
      await this.scheduleApi.createSlot(organizationId, tournamentId, fieldId, {
        startTime: start.toISOString(),
        endTime: new Date(start.getTime() + minutes * 60_000).toISOString(),
        label: draft.label.trim() || undefined,
      });
      this.setSlotDraft(fieldId, 'label', '');
      await this.loadBoard();
    } catch (error) {
      this.errorMessage.set(this.boardApiMessage(error) ?? 'organizer.wizard.errorGeneric');
    }
  }

  protected async deleteSlot(slotId: string): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      await this.scheduleApi.deleteSlot(organizationId, tournamentId, slotId);
      await this.loadBoard();
    } catch (error) {
      this.errorMessage.set(this.boardApiMessage(error) ?? 'organizer.wizard.errorGeneric');
    }
  }

  private boardApiMessage(error: unknown): string | null {
    const message =
      error && typeof error === 'object' && 'error' in error
        ? ((error as { error?: { message?: unknown } }).error?.message ?? null)
        : null;
    return typeof message === 'string' ? message : null;
  }

  protected boardClock(iso: string): string {
    return new Date(iso).toLocaleString(this.transloco.getActiveLang() || 'fr', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  // ---- drag & drop: hold, then the card follows the finger ----
  protected readonly dragItem = signal<{
    slotId: string;
    matchId: string | null;
    fieldId: string;
    index: number;
    width: number;
    offsetX: number;
    offsetY: number;
  } | null>(null);
  protected readonly ghost = signal<{ x: number; y: number } | null>(null);
  protected readonly dropTarget = signal<{ fieldId: string; index: number } | null>(null);
  private pressTimer: ReturnType<typeof setTimeout> | null = null;
  private pressStart: { x: number; y: number } | null = null;

  protected readonly draggedMatch = computed(() => {
    const id = this.dragItem()?.matchId;
    return id ? (this.boardMatches().find((match) => match.id === id) ?? null) : null;
  });
  protected readonly draggedSlot = computed(() => {
    const item = this.dragItem();
    return item
      ? ((this.boardSlots().get(item.fieldId) ?? []).find((slot) => slot.id === item.slotId) ??
          null)
      : null;
  });

  protected onCardTouchStart(
    event: TouchEvent,
    fieldId: string,
    index: number,
    slot: ScheduleSlot,
  ): void {
    const touch = event.touches[0];
    if (!touch || event.touches.length > 1) {
      return;
    }
    const card = event.currentTarget as HTMLElement;
    this.pressStart = { x: touch.clientX, y: touch.clientY };
    this.clearPress();
    this.pressTimer = setTimeout(() => {
      const rect = card.getBoundingClientRect();
      this.dragItem.set({
        slotId: slot.id,
        matchId: this.boardMatchBySlot().get(slot.id)?.id ?? null,
        fieldId,
        index,
        width: rect.width,
        offsetX: touch.clientX - rect.left,
        offsetY: touch.clientY - rect.top,
      });
      this.ghost.set({ x: rect.left, y: rect.top });
      navigator.vibrate?.(15);
    }, 350);
  }

  protected onCardTouchMove(event: TouchEvent): void {
    const touch = event.touches[0];
    if (!touch) {
      return;
    }
    const item = this.dragItem();
    if (!item) {
      // Moving before the hold completes is a scroll, not a drag.
      if (
        this.pressStart &&
        Math.hypot(touch.clientX - this.pressStart.x, touch.clientY - this.pressStart.y) > 10
      ) {
        this.clearPress();
      }
      return;
    }
    event.preventDefault();
    this.ghost.set({ x: touch.clientX - item.offsetX, y: touch.clientY - item.offsetY });
    if (touch.clientY < 140) {
      void this.content()?.scrollByPoint(0, -16, 0);
    } else if (touch.clientY > window.innerHeight - 140) {
      void this.content()?.scrollByPoint(0, 16, 0);
    }
    const element = document.elementFromPoint(touch.clientX, touch.clientY) as HTMLElement | null;
    const fieldEl = element?.closest<HTMLElement>('[data-field-id]');
    if (!fieldEl || element?.closest('[data-drop-placeholder]')) {
      return;
    }
    const fieldId = fieldEl.dataset['fieldId']!;
    const slotEl = element?.closest<HTMLElement>('[data-slot-index]');
    let index = (this.boardSlots().get(fieldId) ?? []).length;
    if (slotEl) {
      const rect = slotEl.getBoundingClientRect();
      index =
        Number(slotEl.dataset['slotIndex']) + (touch.clientY > rect.top + rect.height / 2 ? 1 : 0);
    }
    const current = this.dropTarget();
    if (current?.fieldId !== fieldId || current.index !== index) {
      this.dropTarget.set({ fieldId, index });
    }
  }

  protected async onCardTouchEnd(): Promise<void> {
    this.clearPress();
    const item = this.dragItem();
    const target = this.dropTarget();
    this.dragItem.set(null);
    this.ghost.set(null);
    this.dropTarget.set(null);
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    if (!item || !target || !organizationId || !tournamentId) {
      return;
    }
    const index =
      item.fieldId === target.fieldId && item.index < target.index
        ? target.index - 1
        : target.index;
    if (item.fieldId === target.fieldId && index === item.index) {
      return;
    }
    this.errorMessage.set(null);
    try {
      await this.scheduleApi.move(organizationId, tournamentId, {
        timeSlotId: item.slotId,
        fieldId: target.fieldId,
        index,
      });
      await this.loadBoard();
    } catch (error) {
      this.errorMessage.set(this.boardApiMessage(error) ?? 'organizer.wizard.errorGeneric');
    }
  }

  private clearPress(): void {
    if (this.pressTimer) {
      clearTimeout(this.pressTimer);
      this.pressTimer = null;
    }
  }

  // Time the dragged card will start at, shown in the open space.
  protected readonly dropPreviewTime = computed(() => {
    const target = this.dropTarget();
    const item = this.dragItem();
    const dragged = this.draggedSlot();
    if (!target || !item || !dragged) {
      return null;
    }
    const lengthMs = new Date(dragged.endTime).getTime() - new Date(dragged.startTime).getTime();
    // A whole slot (match + pause), like the API: fields stay on the same times.
    const step = lengthMs + scheduleRotationGapMs(this.boardSlots().values(), lengthMs);
    const draggedStart = new Date(dragged.startTime).getTime();
    const column = (this.boardSlots().get(target.fieldId) ?? [])
      .filter((slot) => slot.id !== dragged.id)
      .map((slot) => {
        const start = new Date(slot.startTime).getTime();
        const moved = item.fieldId === target.fieldId && start >= draggedStart;
        return {
          start: start - (moved ? step : 0),
          end: new Date(slot.endTime).getTime() - (moved ? step : 0),
        };
      });
    const index =
      item.fieldId === target.fieldId && item.index < target.index
        ? target.index - 1
        : target.index;
    const start =
      column.length === 0
        ? draggedStart
        : index < column.length
          ? column[index].start
          : column[column.length - 1].end + step - lengthMs;
    return this.boardClock(new Date(start).toISOString());
  });

  constructor() {
    // No format yet, or a new tournament switching sport: the sport's usual one.
    effect(() => {
      const sportName = this.sportName();
      const format = this.gameFormat();
      if (!sportName) {
        return;
      }
      const editing = untracked(() => this.mode() === 'edit');
      if (!format || (!editing && !gameFormatsFor(sportName).includes(format))) {
        this.gameFormat.set(defaultGameFormat(sportName));
      }
    });
    // The board follows the calendar: loaded once one exists, refreshed after a regeneration.
    effect(() => {
      if (this.matches()) {
        void this.loadBoard();
      }
    });
    // Back on Calendrier from another step (structure, teams changed...):
    // what it shows is read again.
    let previousStep = this.step();
    effect(() => {
      const step = this.step();
      const entering = step === 4 && previousStep !== 4;
      previousStep = step;
      if (!entering) return;
      untracked(() => {
        if (!this.initializing() && (this.mode() === 'edit' || this.matches() !== null)) {
          void this.loadCalendar();
        }
      });
    });
    effect(() => {
      // First publish too: the footer says « Publier » when it costs nothing.
      if (this.step() === 5 && (this.isRepublish() || this.tournamentId)) {
        void this.loadPublicationQuote();
      }
    });
    const organizationId = this.auth.organizations()[0]?.id;
    this.organizationId = organizationId ?? null;
    void this.publicApi.listSports().then((sports) => {
      this.sports.set(sports);
      // « Senior » like the website's creation form (it used to be the
      // sport's name, the alphabetically first one -- « Badminton »).
      if (this.categoryDrafts().length === 0) this.categoryDrafts.set([this.newCategory('Senior')]);
    });
    if (organizationId) {
      void this.organizationsApi
        .getSubscriptionStatus(organizationId)
        .then((status) => this.subscriptionStatus.set(status));
      if (this.storeBilling) {
        void this.iap
          .launchOfferPrices('annual_subscription')
          .then((prices) => this.storeLaunchPrices.set(prices));
      }
      void this.organizationsApi
        .getLaunchPromoStatus(organizationId)
        .then((promo) => this.launchPromo.set(promo))
        .catch(() => this.launchPromo.set(null));
    }
    const editId = this.route.snapshot.paramMap.get('id');
    if (editId && organizationId) {
      this.mode.set('edit');
      this.tournamentId = editId;
      this.competitionOrder.set(this.readCompetitionOrder());
      void this.loadForEdit(organizationId, editId);
    }
  }

  /** Edit-mode-only preload, run once from the constructor -- fetches everything the wizard's 5 steps need to prefill, in the same dependency order the create flow builds it up in (tournament -> category -> teams/structure -> calendar). A failure here is fatal to the whole page (nothing meaningful to show without it), unlike the per-step errorMessage() used everywhere else. */
  private async loadForEdit(organizationId: string, tournamentId: string): Promise<void> {
    this.initializing.set(true);
    try {
      const tournament = await this.tournamentsApi.getTournament(organizationId, tournamentId);
      this.name.set(tournament.name);
      this.sportId.set(tournament.sportId);
      this.gameFormat.set(tournament.format ?? '');
      this.isOnline.set(tournament.isOnline);
      this.divisionsAsSeparateCompetitions.set(tournament.divisionsAsSeparateCompetitions);
      this.isListed.set(tournament.isListed);
      this.theme.set(tournament.theme);
      this.organizerClubId.set(tournament.organizerClubId ?? '');
      this.organizerByClub.set(true);
      this.organizerClubLabel.set(tournament.organizerClubName ?? '');
      this.organizerClubLogo.set(
        tournament.organizerClubId ? this.assetUrl.resolve(tournament.logoUrl) : null,
      );
      void this.loadPendingRegistrations(organizationId, tournamentId);
      void this.loadRegistrationSettings();
      this.currentStatus.set(tournament.status);
      if (tournament.startDate) {
        this.startDate.set(tournament.startDate.slice(0, 10));
      }
      this.loadedEndDate = tournament.endDate?.slice(0, 10) ?? null;
      // The existing venue, so Infos shows it and a rename is saved on it
      // (it used to be ignored once the tournament existed).
      const [venue] = await this.creationApi.listVenues(organizationId, tournamentId);
      if (venue) {
        this.existingVenue = venue;
        this.venueName.set(venue.name);
        this.venueAddress.set(venue.address);
      }
      this.headerBackgroundSaved = tournament.headerBackgroundUrl
        ? (headerBackgroundPresetOf(tournament.headerBackgroundUrl) ?? 'other')
        : null;
      this.headerBackgroundChoice.set(this.headerBackgroundSaved);

      const categories = await this.creationApi.listCategories(organizationId, tournamentId);
      if (!categories.length) {
        // Created but abandoned before Infos ever finished (no category yet)
        // -- nothing further to preload, the rest of the wizard just runs
        // the normal create flow from here.
        return;
      }
      this.categoryDrafts.set(
        categories.map((category) => ({
          ...category,
          localKey: `saved-${category.id}`,
          divisions: (category.divisions ?? []).map((division) => ({
            ...division,
            localKey: `saved-${division.id}`,
          })),
        })),
      );
      this.selectedCompetitionKey.set(
        this.divisionsAsSeparateCompetitions() && categories[0].divisions[0]?.id
          ? `${categories[0].id}|${categories[0].divisions[0].id}`
          : `${categories[0].id}|none`,
      );
      const category = categories[0];
      this.categoryId = category.id;
      await this.refreshUnassignedTeams();

      const [teams] = await Promise.all([
        this.teamsApi.listTeams(
          organizationId,
          tournamentId,
          category.id,
          this.divisionsAsSeparateCompetitions()
            ? (category.divisions[0]?.id ?? 'none')
            : undefined,
        ),
      ]);
      this.teams.set(
        teams.map((team) => ({
          id: team.id,
          name: team.name,
          logoUrl: team.logoUrl,
          categoryId: team.categoryId,
          divisionId: team.divisionId,
        })),
      );

      for (const option of this.competitionOptions()) {
        const [scopeCategoryId, scopeDivisionId] = option.value.split('|');
        await this.loadStructureForScope(
          scopeCategoryId,
          scopeDivisionId === 'none' ? null : scopeDivisionId,
          option.value,
        );
      }
      this.structureSummary.set(
        this.structureSummariesByScope.get(this.selectedCompetitionKey()) ?? null,
      );
      this.structureSummary.set(
        this.structureSummariesByScope.get(this.selectedCompetitionKey()) ?? null,
      );
      await this.loadCalendar();
    } catch {
      this.errorMessage.set('organizer.wizard.errorGeneric');
    } finally {
      this.initializing.set(false);
      // ?step=2 -- the quick plateau flow lands straight on Équipes to
      // rename its "Équipe N" placeholders.
      const step = Number(this.route.snapshot.queryParamMap.get('step'));
      if (step >= 1 && step <= 5) {
        this.step.set(step as 1 | 2 | 3 | 4 | 5);
      }
    }
  }

  private newCategory(name = ''): WizardCategoryDraft {
    return {
      localKey: `draft-${++this.localDraftKey}`,
      name,
      divisions: [],
      registrationFeeCents: null,
      registrationFeeCurrency: null,
      maxTeams: null,
    };
  }
  /** The usual age categories, one tap each (same list as the website). */
  protected readonly ageCategories = AGE_CATEGORIES;

  protected hasCategory(name: string): boolean {
    return this.categoryDrafts().some((category) => category.name.trim() === name);
  }

  /** A chip adds its category, or removes it (never the last one). */
  protected toggleAgeCategory(name: string): void {
    const drafts = this.categoryDrafts();
    const index = drafts.findIndex((category) => category.name.trim() === name);
    if (index >= 0) {
      if (drafts.length > 1) void this.removeCategory(index);
      return;
    }
    const empty = drafts.findIndex((category) => !category.name.trim());
    if (empty >= 0) {
      this.updateCategoryDraft(empty, name);
      return;
    }
    this.categoryDrafts.update((items) => [...items, this.newCategory(name)]);
  }

  protected addCategory(): void {
    this.categoryDrafts.update((items) => [...items, this.newCategory()]);
  }
  protected readonly categoryDraftsValid = computed(
    () =>
      this.categoryDrafts().length > 0 &&
      this.categoryDrafts().every(
        (category) =>
          category.name.trim().length > 0 &&
          category.divisions.every((division) => division.name.trim().length > 0),
      ),
  );
  protected async removeCategory(index: number): Promise<void> {
    const item = this.categoryDrafts()[index];
    if (!item) return;
    try {
      if (item.id && this.organizationId && this.tournamentId)
        await this.creationApi.removeCategory(this.organizationId, this.tournamentId, item.id);
      this.categoryDrafts.update((items) => items.filter((_, i) => i !== index));
    } catch (error) {
      this.errorMessage.set(this.boardApiMessage(error) ?? 'organizer.wizard.errorGeneric');
    }
  }
  protected updateCategoryDraft(index: number, name: string): void {
    this.categoryDrafts.update((items) =>
      items.map((item, i) => (i === index ? { ...item, name } : item)),
    );
  }
  protected addDivision(index: number): void {
    this.categoryDrafts.update((items) =>
      items.map((item, i) =>
        i === index
          ? {
              ...item,
              divisions: [
                ...item.divisions,
                { localKey: `draft-${++this.localDraftKey}`, name: '' },
              ],
            }
          : item,
      ),
    );
  }
  protected async removeDivision(categoryIndex: number, divisionIndex: number): Promise<void> {
    const item = this.categoryDrafts()[categoryIndex];
    const division = item?.divisions[divisionIndex];
    if (!item || !division) return;
    try {
      if (division.id && this.organizationId && this.tournamentId)
        await this.creationApi.removeDivision(this.organizationId, this.tournamentId, division.id);
      this.categoryDrafts.update((items) =>
        items.map((row, i) =>
          i === categoryIndex
            ? { ...row, divisions: row.divisions.filter((_, j) => j !== divisionIndex) }
            : row,
        ),
      );
    } catch (error) {
      this.errorMessage.set(this.boardApiMessage(error) ?? 'organizer.wizard.errorGeneric');
    }
  }
  protected updateDivisionDraft(categoryIndex: number, divisionIndex: number, name: string): void {
    this.categoryDrafts.update((items) =>
      items.map((item, i) =>
        i === categoryIndex
          ? {
              ...item,
              divisions: item.divisions.map((d, j) => (j === divisionIndex ? { ...d, name } : d)),
            }
          : item,
      ),
    );
  }

  /** One-line, best-effort description of an already-generated structure for the read-only Structure step -- not trying to reproduce the full admin-web Structure page, just enough context that "you already have one" reads as more than a bare fact. */
  private summarizeStructure(realPhases: OrganizerPhase[]): string {
    const groupStage = realPhases.find((phase) => phase.type === 'GROUP_STAGE');
    const hasKnockout = realPhases.some((phase) => phase.type === 'KNOCKOUT');
    const poolCount = groupStage?.groups.length ?? 0;
    const lang = this.transloco.getActiveLang();
    if (groupStage && hasKnockout) {
      return this.transloco.translate(
        'organizer.wizard.structure.summary.poolsKnockout',
        { count: poolCount },
        lang,
      );
    }
    if (groupStage) {
      return this.transloco.translate(
        'organizer.wizard.structure.summary.pools',
        { count: poolCount },
        lang,
      );
    }
    return this.transloco.translate('organizer.wizard.structure.summary.knockoutOnly', {}, lang);
  }

  private saveStructureDraft(key: string): void {
    if (!key) return;
    this.structureDraftsByScope.set(key, {
      format: this.format(),
      poolCount: this.poolCount(),
      qualifiersPerPool: this.qualifiersPerPool(),
      multiTier: this.multiTier(),
      tiers: this.tiers().map((tier) => ({ ...tier })),
      bestOfPositionEnabled: this.bestOfPositionEnabled(),
      bestPosition: this.bestPosition(),
      bestCount: this.bestCount(),
    });
  }

  private restoreStructureDraft(key: string): void {
    const draft = this.structureDraftsByScope.get(key);
    if (!draft) {
      this.format.set('pools-knockout');
      this.poolCount.set('4');
      this.qualifiersPerPool.set('2');
      this.multiTier.set(false);
      this.tiers.set([]);
      this.bestOfPositionEnabled.set(false);
      this.bestPosition.set('');
      this.bestCount.set('');
      return;
    }
    this.format.set(draft.format);
    this.poolCount.set(draft.poolCount);
    this.qualifiersPerPool.set(draft.qualifiersPerPool);
    this.multiTier.set(draft.multiTier);
    this.tiers.set(draft.tiers.map((tier) => ({ ...tier })));
    this.bestOfPositionEnabled.set(draft.bestOfPositionEnabled);
    this.bestPosition.set(draft.bestPosition);
    this.bestCount.set(draft.bestCount);
  }

  private async loadStructureForScope(
    categoryId: string,
    divisionId: string | null,
    key: string,
  ): Promise<void> {
    if (!this.organizationId || !this.tournamentId) return;
    const phases = await this.creationApi.listPhases(
      this.organizationId,
      this.tournamentId,
      categoryId,
    );
    const realPhases = phases.filter(
      (phase) =>
        !phase.isSeedPhase &&
        (!this.divisionsAsSeparateCompetitions() || phase.divisionId === divisionId),
    );
    const summary = realPhases.length ? this.summarizeStructure(realPhases) : null;
    const groupPhaseId = realPhases.find((phase) => phase.type === 'GROUP_STAGE')?.id ?? null;
    this.structureSummariesByScope.set(key, summary);
    this.groupPhaseIdsByScope.set(key, groupPhaseId);
    this.markStructured(key, summary !== null);
    if (key === this.selectedCompetitionKey()) {
      this.structureSummary.set(summary);
      this.groupPhaseId = groupPhaseId;
    }
  }

  /** Competitions (option values) that have a structure, i.e. something to schedule. */
  protected readonly structuredScopes = signal<ReadonlySet<string>>(new Set());

  private markStructured(key: string, structured: boolean): void {
    this.structuredScopes.update((scopes) => {
      const next = new Set(scopes);
      if (structured) next.add(key);
      else next.delete(key);
      return next;
    });
  }

  /** Loads every competition's structure once, for the calendar's order list. */
  private async loadAllStructures(): Promise<void> {
    for (const option of this.competitionOptions()) {
      if (this.structureSummariesByScope.has(option.value)) continue;
      const [categoryId, divisionKey] = option.value.split('|');
      await this.loadStructureForScope(
        categoryId,
        divisionKey === 'none' ? null : divisionKey,
        option.value,
      );
    }
  }

  private resetCalendarSettings(): void {
    this.matches.set(null);
    this.scheduleDate.set(this.startDate() || tomorrowIsoDate());
    this.scheduleTime.set('09:00');
    this.fieldCount.set(this.plannedFieldCount());
  }

  private async loadCalendarForScope(key: string): Promise<void> {
    this.resetCalendarSettings();
    this.boardFields.set([]);
    this.boardPhases.set([]);
    this.boardSlots.set(new Map());
    this.boardMatches.set([]);
    const [categoryId, divisionKey] = key.split('|');
    if (!categoryId || !this.organizationId || !this.tournamentId) return;
    void this.refreshUnassignedTeams().then(() => this.loadAllStructures());
    if (!this.groupPhaseIdsByScope.has(key)) {
      await this.loadStructureForScope(
        categoryId,
        divisionKey === 'none' ? null : divisionKey,
        key,
      );
    }
    if (key !== this.selectedCompetitionKey()) return;
    this.groupPhaseId = this.groupPhaseIdsByScope.get(key) ?? null;
    if (!this.groupPhaseId) return;
    const matches = await this.creationApi.listMatches(
      this.organizationId,
      this.tournamentId,
      this.groupPhaseId,
    );
    if (key !== this.selectedCompetitionKey() || this.showingAll()) return;
    if (matches.length === 0) return;
    this.matches.set(matches);
    this.applyCalendarSettingsFrom(matches);
  }

  /** The generation form starts from the existing calendar (first kickoff, fields used). */
  private applyCalendarSettingsFrom(matches: MatchSummary[]): void {
    const starts = matches
      .map((match) => match.timeSlot?.startTime)
      .filter((start): start is string => !!start)
      .sort();
    if (starts[0]) {
      const first = new Date(starts[0]);
      this.scheduleDate.set(toIsoDate(first));
      this.scheduleTime.set(
        `${String(first.getHours()).padStart(2, '0')}:${String(first.getMinutes()).padStart(2, '0')}`,
      );
    }
    const fieldNames = new Set(matches.map((match) => match.timeSlot?.field.name));
    fieldNames.delete(undefined);
    this.fieldCount.set(String(Math.max(1, fieldNames.size)));
  }

  /**
   * No native subscription-management UI yet -- opens the web app's own page
   * in the system browser, same pattern as the Stripe publication checkout
   * in submitPublish() below. Never called on iOS: the template hides this
   * button entirely there (isIosNative), so this early return is only a
   * defensive backstop, not the actual gate.
   */
  protected openSubscriptionManagement(): void {
    if (this.isIosNative) {
      return;
    }
    const status = this.subscriptionStatus();
    if (this.storeBilling && status?.status === 'ACTIVE' && status.billedBy === 'GOOGLE_PLAY') {
      // Android, subscribed through Google Play: cancelling/managing it is
      // Play's own subscriptions page. Paid by card on the web (Stripe), it
      // stays the web app's page below.
      window.open(
        `https://play.google.com/store/account/subscriptions?sku=annual_subscription&package=${ANDROID_PACKAGE_NAME}`,
        '_blank',
        'noopener',
      );
      return;
    }
    window.open(`${environment.webUrl}/admin/organization/subscription`, '_blank', 'noopener');
  }

  /**
   * iOS-only counterpart of openSubscriptionManagement above, for the one
   * action that *is* available natively: subscribing itself (App Review
   * guideline 3.1.1, same StoreKit-only posture as submitPublish()'s own
   * IAP branch). No PENDING_PAYMENT/checkoutUrl round-trip to start first
   * here -- unlike a tournament-tier purchase, there's no order to size
   * (subscription price is fixed), so this goes straight to StoreKit;
   * confirmSubscriptionPaymentViaIap resolves it against RevenueCat
   * server-side afterwards, same "never trust the client" posture.
   */
  protected async subscribeInApp(): Promise<void> {
    const organizationId = this.organizationId;
    if (!organizationId || this.submitting()) {
      return;
    }
    this.submitting.set(true);
    this.errorMessage.set(null);
    this.errorDetail.set(null);
    try {
      // Android: Google Play's launch offer (-50 %) while the launch discount
      // lasts, no code needed; on iOS Apple applies its introductory offer
      // by itself.
      await this.iap.purchase('annual_subscription', {
        launchOffer: !!this.launchDiscount(),
      });
    } catch (error) {
      this.submitting.set(false);
      if (error instanceof IapCancelledError) {
        // Organizer backed out of the native purchase sheet themselves --
        // a normal outcome, not an error, same as submitPublish()'s own
        // IapCancelledError handling.
        return;
      }
      // Same split as submitPublish(): the store refused before charging
      // anything, as opposed to a charge our server couldn't confirm.
      this.errorDetail.set(describeError(error) || null);
      this.errorMessage.set(
        error instanceof Error && error.message.startsWith('IAP product not found')
          ? 'organizer.wizard.publish.errorProduct'
          : 'organizer.wizard.publish.errorPurchase',
      );
      return;
    }
    try {
      const status = await this.organizationsApi.confirmSubscriptionPaymentViaIap(organizationId);
      this.subscriptionStatus.set(status);
    } catch (error) {
      this.errorDetail.set(describeError(error) || null);
      this.errorMessage.set('organizer.wizard.publish.subscribeError');
    } finally {
      this.submitting.set(false);
    }
  }

  /** Android/web only (see launchPromo): same redemption as apps/web's subscription page -- also unlocks Google Play's launch offer on the subscription (subscribeInApp). */
  protected async redeemPromo(): Promise<void> {
    const organizationId = this.organizationId;
    const code = this.promoCode().trim();
    if (!organizationId || !code || this.redeemingPromo() || this.isIosNative) {
      return;
    }
    this.redeemingPromo.set(true);
    this.promoError.set(false);
    try {
      this.launchPromo.set(await this.organizationsApi.redeemLaunchPromo(organizationId, code));
      this.promoCode.set('');
    } catch {
      this.promoError.set(true);
    } finally {
      this.redeemingPromo.set(false);
    }
  }

  /**
   * iOS: -50% on the annual subscription through Apple's offer code
   * (IapService.LAUNCH_OFFER_CODE). Apple's sheet can't be pre-filled, so
   * the code goes to the clipboard first, ready to paste.
   */
  protected async redeemOfferCodeIos(): Promise<void> {
    try {
      await Clipboard.write({ string: this.launchOfferCode });
    } catch {
      // Clipboard refused: the code stays on screen, typed by hand.
    }
    try {
      await this.iap.presentOfferCodeSheet();
      this.offerCodeOpened.set(true);
    } catch (error) {
      this.errorDetail.set(describeError(error) || null);
      this.errorMessage.set('organizer.wizard.publish.errorPurchase');
    }
  }

  /** After Apple's offer-code sheet: records the discounted subscription server-side. */
  protected async confirmOfferCodeIos(): Promise<void> {
    const organizationId = this.organizationId;
    if (!organizationId || this.submitting()) {
      return;
    }
    this.submitting.set(true);
    this.errorMessage.set(null);
    this.errorDetail.set(null);
    try {
      this.subscriptionStatus.set(
        await this.organizationsApi.confirmSubscriptionPaymentViaIap(organizationId),
      );
      this.offerCodeOpened.set(false);
    } catch (error) {
      this.errorDetail.set(describeError(error) || null);
      this.errorMessage.set('organizer.wizard.publish.subscribeError');
    } finally {
      this.submitting.set(false);
    }
  }

  protected tierPlanLabel(tier: PublicationTierCode): string {
    return this.transloco.translate(`organizer.wizard.teams.tierModal.plans.${tier}`);
  }

  protected tierUpgradeAmount(tier: PublicationTierExceeded): string {
    const storePrice = this.tierStorePrice();
    if (storePrice) {
      return storePrice;
    }
    return new Intl.NumberFormat(this.transloco.getActiveLang(), {
      style: 'currency',
      currency: tier.currency.toUpperCase(),
    }).format(tier.upgradeAmountCents / 100);
  }

  /**
   * On iOS/Android the tier is bought as a store product, whose price point
   * (e.g. 18,99 €) is the one charged -- not the web (Stripe) price. Same
   * product as the API picks (TournamentsService.iapProductIdForCheckout):
   * the upgrade product from Standard, the required tier's own product otherwise.
   */
  private async loadTierStorePrice(tier: PublicationTierExceeded): Promise<void> {
    this.tierStorePrice.set(null);
    if (!this.storeBilling || tier.requiredTier === 'FREE') {
      return;
    }
    const productId: IapProductId =
      tier.currentTier === 'STANDARD'
        ? 'tournament_publication_upgrade_standard_to_large'
        : tier.requiredTier === 'LARGE'
          ? 'tournament_publication_large'
          : 'tournament_publication_standard';
    const price = await this.iap.storePrice(productId);
    if (this.tierModal() === tier) {
      this.tierStorePrice.set(price);
    }
  }

  protected closeTierModal(): void {
    if (!this.tierUpgrading()) {
      this.tierModal.set(null);
    }
  }

  /**
   * Pays the gap to the plan the blocked team needs, then adds that team.
   * iOS/Android buy the matching store product (App Store, Google Play); elsewhere
   * Stripe Checkout opens in the browser and the organizer taps "Ajouter"
   * again once back.
   */
  protected async upgradeTierForTeam(): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    if (!organizationId || !tournamentId || this.tierUpgrading()) {
      return;
    }
    this.tierUpgrading.set(true);
    this.errorDetail.set(null);
    try {
      const result = await this.tournamentsApi.payForTeamAdditionTier(
        organizationId,
        tournamentId,
        1,
      );
      if (result.status === 'PENDING_PAYMENT') {
        if (!this.storeBilling) {
          window.open(result.checkoutUrl, '_blank', 'noopener');
          this.tierModal.set(null);
          return;
        }
        if (!result.iapProductId) {
          this.errorMessage.set('organizer.wizard.publish.errorProduct');
          return;
        }
        try {
          await this.iap.purchase(result.iapProductId);
        } catch (error) {
          if (!(error instanceof IapCancelledError)) {
            this.errorDetail.set(describeError(error) || null);
            this.errorMessage.set('organizer.wizard.publish.errorPurchase');
          }
          return;
        }
        await this.tournamentsApi.confirmPublicationPaymentViaIap(
          organizationId,
          tournamentId,
          result.iapProductId,
        );
      }
      this.tierModal.set(null);
    } catch (error) {
      this.errorDetail.set(describeError(error) || null);
      this.errorMessage.set('organizer.wizard.teams.tierModal.upgradeError');
      return;
    } finally {
      this.tierUpgrading.set(false);
    }
    await this.addTeam();
  }

  /** Second choice of the popup: the annual subscription, which covers every tournament. */
  protected async subscribeForTeam(): Promise<void> {
    if (!this.storeBilling) {
      this.tierModal.set(null);
      this.openSubscriptionManagement();
      return;
    }
    this.tierUpgrading.set(true);
    try {
      await this.subscribeInApp();
    } finally {
      this.tierUpgrading.set(false);
    }
    if (this.subscriptionStatus()?.status === 'ACTIVE') {
      this.tierModal.set(null);
      await this.addTeam();
    }
  }

  protected onHeaderBackgroundFileSelected(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0] ?? null;
    if (file) {
      this.headerBackgroundFile.set(file);
      this.headerBackgroundChoice.set('other');
    }
  }

  /** Best-effort, same as the logo: a rejected upload (free tier) must not block the wizard. */
  private async saveHeaderBackground(organizationId: string, tournamentId: string): Promise<void> {
    const choice = this.headerBackgroundChoice();
    const file = this.headerBackgroundFile();
    try {
      if (choice === 'other' && file) {
        await this.tournamentsApi.uploadHeaderBackground(organizationId, tournamentId, file);
      } else if (choice && choice !== 'other' && choice !== this.headerBackgroundSaved) {
        await this.tournamentsApi.setHeaderBackgroundPreset(organizationId, tournamentId, choice);
      } else {
        return;
      }
      this.headerBackgroundSaved = choice;
      this.headerBackgroundFile.set(null);
    } catch {
      // Intentionally swallowed -- see comment above.
    }
  }

  protected onVenueInput(value: string): void {
    this.venueName.set(value);
    this.venueAddress.set(null);
    this.venueSearch.query(value);
  }

  protected onVenueSuggestionSelect(index: number): void {
    const suggestion = this.venueSearch.suggestions()[index];
    if (!suggestion) {
      return;
    }
    this.venueName.set(suggestion.name);
    this.venueAddress.set(suggestion.address);
    this.venueSearch.clear();
  }

  protected onLogoFileSelected(event: Event): void {
    const file = (event.target as HTMLInputElement).files?.[0] ?? null;
    this.logoFile.set(file);
    const previous = this.logoFileUrl();
    if (previous) {
      URL.revokeObjectURL(previous);
    }
    this.logoFileUrl.set(file ? URL.createObjectURL(file) : null);
  }

  /** Pending (and waiting-list) pre-registrations of this tournament. */
  private async loadPendingRegistrations(
    organizationId: string,
    tournamentId: string,
  ): Promise<void> {
    try {
      const all = await firstValueFrom(
        this.http.get<OrganizerRegistration[]>(
          `${environment.apiUrl}/organizations/${organizationId}/tournaments/${tournamentId}/registrations`,
        ),
      );
      this.pendingRegistrations.set(
        all.filter((r) => r.status === 'PENDING' || r.status === 'WAITLIST'),
      );
    } catch {
      this.pendingRegistrations.set([]);
    }
  }

  /** Validating a request creates its team: the list below is reloaded. */
  protected async decideRegistration(
    registration: OrganizerRegistration,
    action: 'confirm' | 'reject',
  ): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    if (!organizationId || !tournamentId || this.registrationBusy()) {
      return;
    }
    this.registrationBusy.set(true);
    try {
      const all = await firstValueFrom(
        this.http.post<OrganizerRegistration[]>(
          `${environment.apiUrl}/organizations/${organizationId}/tournaments/${tournamentId}/registrations/${registration.id}/${action}`,
          {},
        ),
      );
      this.pendingRegistrations.set(
        all.filter((r) => r.status === 'PENDING' || r.status === 'WAITLIST'),
      );
      if (action === 'confirm' && this.categoryId) {
        const scope = this.selectedCompetition();
        const teams = await this.teamsApi.listTeams(
          organizationId,
          tournamentId,
          scope?.categoryId ?? this.categoryId,
          this.divisionsAsSeparateCompetitions() ? (scope?.divisionId ?? 'none') : undefined,
        );
        this.teams.set(
          teams.map((team) => ({
            id: team.id,
            name: team.name,
            logoUrl: team.logoUrl,
            categoryId: team.categoryId,
            divisionId: team.divisionId,
          })),
        );
      }
    } catch {
      this.errorMessage.set('organizer.pendingRegistrations.error');
    } finally {
      this.registrationBusy.set(false);
    }
  }

  protected openRegistrations(): void {
    if (this.tournamentId) {
      void this.router.navigateByUrl(`/organizer/tournaments/${this.tournamentId}/registrations`);
    }
  }

  /** Colorful sport tiles (Infos step): one emoji per seeded sport. */
  protected sportEmoji(name: string): string {
    return SPORT_EMOJI[name] ?? '🏆';
  }

  /** Create mode just queues the name (committed later, see submitTeams()); edit mode creates it right away since there's no later "Suivant" that owns Équipes changes there. */
  protected toggleClubSearch(): void {
    const enabled = !this.useClubSearch();
    this.useClubSearch.set(enabled);
    this.clubSearch.clear();
    try {
      localStorage.setItem(CLUB_SEARCH_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // Storage unavailable: the choice just isn't remembered.
    }
  }

  protected onTeamInput(value: string): void {
    this.teamInput.set(value);
    this.teamClubId.set('');
    this.teamClubLogo.set(null);
    if (this.useClubSearch() && this.clubSearchAvailable()) {
      this.clubSearch.query(value);
    }
  }

  protected onClubSelect(index: number): void {
    const club = this.clubSearch.suggestions()[index];
    if (!club) {
      return;
    }
    this.teamInput.set(club.name);
    this.teamClubId.set(club.externalId);
    this.teamClubLogo.set(club.logoUrl);
    this.clubSearch.clear();
  }

  protected toggleOrganizerByClub(): void {
    this.organizerByClub.update((value) => !value);
  }

  protected onOrganizerClubInput(value: string): void {
    this.organizerClubQuery.set(value);
    this.organizerClubSearch.query(value);
  }

  protected onOrganizerClubSelect(index: number): void {
    const club = this.organizerClubSearch.suggestions()[index];
    if (!club) {
      return;
    }
    this.organizerClubId.set(club.externalId);
    this.organizerClubLabel.set(club.name);
    this.organizerClubLogo.set(this.assetUrl.resolve(club.logoUrl));
    this.organizerClubQuery.set('');
    this.organizerClubSearch.clear();
  }

  protected unlinkOrganizerClub(): void {
    this.organizerClubId.set('');
    this.organizerClubLabel.set('');
    this.organizerClubLogo.set(null);
  }

  // Only while the box is ticked and the club is of the chosen sport
  // (the sport may have changed since it was picked).
  /** « Organisé par un club » ticked: the club must then be picked. */
  protected organizerClubMissing(): boolean {
    return this.clubSport() !== null && this.organizerByClub() && !this.organizerClubToSave();
  }

  private organizerClubToSave(): string {
    const id = this.organizerClubId();
    const sport = this.clubSport();
    if (!this.organizerByClub() || !id || !sport) {
      return '';
    }
    const idSport = id.startsWith('fff:') ? 'football' : id.split(':')[1];
    return idSport === sport ? id : '';
  }

  private clubLocation(club: ClubSuggestion): string {
    const place = [club.postalCode, club.city].filter(Boolean).join(' ');
    if (place) {
      return place;
    }
    return club.department
      ? this.transloco.translate('organizer.wizard.teams.club.department', {
          code: club.department,
        })
      : '';
  }

  protected async addTeam(): Promise<void> {
    const name = this.teamInput().trim();
    if (!name || this.submitting()) {
      return;
    }
    const externalClubId = this.teamClubId() || null;
    if (this.mode() === 'create') {
      const logoUrl = this.teamClubLogo();
      const scope = this.selectedCompetition();
      this.teams.update((teams) => [
        ...teams,
        {
          id: null,
          name,
          externalClubId,
          logoUrl,
          categoryId: scope?.categoryId,
          divisionId: this.divisionsAsSeparateCompetitions()
            ? scope?.divisionId
            : this.newTeamDivisionId() || null,
        },
      ]);
      this.resetTeamInput();
      return;
    }
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    const categoryId = this.categoryId;
    if (!organizationId || !tournamentId || !categoryId) {
      return;
    }
    this.submitting.set(true);
    this.errorMessage.set(null);
    try {
      const team = await this.teamsApi.createTeam(organizationId, tournamentId, {
        name,
        categoryId,
        divisionId: this.divisionsAsSeparateCompetitions()
          ? (this.selectedCompetition()?.divisionId ?? undefined)
          : this.newTeamDivisionId() || undefined,
        externalClubId: externalClubId ?? undefined,
      });
      this.teams.update((teams) => [
        ...teams,
        {
          id: team.id,
          name: team.name,
          externalClubId,
          logoUrl: team.logoUrl,
          categoryId: team.categoryId,
          divisionId: team.divisionId,
        },
      ]);
      this.resetTeamInput();
    } catch (error) {
      // The published tournament would move to a paid tier: offer the next
      // plan instead of a generic "try again". The typed name stays in the
      // field, so the team is added right after the payment.
      const tier = publicationTierExceeded(error);
      if (tier) {
        this.tierModal.set(tier);
        void this.loadTierStorePrice(tier);
      } else {
        this.errorMessage.set('organizer.wizard.teams.errorAdd');
      }
    } finally {
      this.submitting.set(false);
    }
  }

  protected async selectCompetition(key: string): Promise<void> {
    if (!key || key === this.selectedCompetitionKey()) return;
    const requestGeneration = ++this.teamScopeRequestGeneration;
    const isCurrentTeamScopeRequest = () =>
      requestGeneration === this.teamScopeRequestGeneration &&
      key === this.selectedCompetitionKey();
    const previousKey = this.selectedCompetitionKey();
    if (this.step() === 3) this.saveStructureDraft(previousKey);
    if (this.mode() === 'create' && previousKey)
      this.queuedTeamsByScope.set(previousKey, this.teams());
    this.selectedCompetitionKey.set(key);
    if (this.step() === 3) {
      this.restoreStructureDraft(key);
      this.structureSummary.set(this.structureSummariesByScope.get(key) ?? null);
      const scope = this.selectedCompetition();
      if (
        this.mode() === 'edit' &&
        scope &&
        !this.structureSummariesByScope.has(key) &&
        this.organizationId &&
        this.tournamentId
      ) {
        await this.loadStructureForScope(scope.categoryId, scope.divisionId, key);
        this.structureSummary.set(this.structureSummariesByScope.get(key) ?? null);
      }
      this.groupPhaseId = this.groupPhaseIdsByScope.get(key) ?? null;
    }
    if (this.step() === 4) {
      const scope = this.selectedCompetition();
      if (scope) this.categoryId = scope.categoryId;
      await this.loadCalendarForScope(key);
    }
    this.editingTeamIndex.set(null);
    this.editTeamName.set('');
    this.editTeamDivisionId.set('');
    this.resetTeamInput();
    this.pastedNames.set('');
    this.newTeamDivisionId.set('');
    const scope = this.selectedCompetition();
    if (!scope) return;
    this.categoryId = scope.categoryId;
    if (this.mode() === 'create') {
      this.teams.set(this.queuedTeamsByScope.get(key) ?? []);
      return;
    }
    if (!this.organizationId || !this.tournamentId) return;
    if (!isCurrentTeamScopeRequest()) return;
    try {
      const loaded = await this.teamsApi.listTeams(
        this.organizationId,
        this.tournamentId,
        scope.categoryId,
        this.divisionsAsSeparateCompetitions() ? (scope.divisionId ?? 'none') : undefined,
      );
      if (!isCurrentTeamScopeRequest()) return;
      this.teams.set(
        loaded.map((team) => ({
          id: team.id,
          name: team.name,
          logoUrl: team.logoUrl,
          divisionId: team.divisionId,
          categoryId: team.categoryId,
        })),
      );
    } catch {
      if (!isCurrentTeamScopeRequest()) return;
      this.teams.set([]);
      this.errorMessage.set('organizer.wizard.teams.errorAdd');
    }
  }

  protected updateEditingTeamDivision(divisionId: string): void {
    this.editTeamDivisionId.set(divisionId);
  }

  protected readonly pastedNames = signal('');
  protected readonly placeholderCount = computed(
    () => this.teams().filter((team) => isPlaceholderTeamName(team.name)).length,
  );

  /**
   * One club per line (or comma separated). Edit mode renames the quick
   * plateau's "Équipe N" placeholders first, in order, then adds whatever
   * names are left as new teams; create mode just queues them all, same as
   * typing them one by one.
   */
  protected async applyPastedNames(): Promise<void> {
    const names = this.pastedNames()
      .split(/[\n;,]/)
      .map((name) => name.trim())
      .filter((name) => name.length > 0);
    if (names.length === 0 || this.submitting()) {
      return;
    }
    if (this.mode() === 'create') {
      const scope = this.selectedCompetition();
      this.teams.update((teams) => [
        ...teams,
        ...names.map((name) => ({
          id: null,
          name,
          categoryId: scope?.categoryId,
          divisionId: this.divisionsAsSeparateCompetitions()
            ? scope?.divisionId
            : this.newTeamDivisionId() || null,
        })),
      ]);
      this.pastedNames.set('');
      return;
    }
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    const categoryId = this.categoryId;
    if (!organizationId || !tournamentId || !categoryId) {
      return;
    }
    const renames = assignPastedNames(
      this.teams().filter((team): team is { id: string; name: string } => team.id !== null),
      names.join('\n'),
    );
    const placeholders = this.placeholderCount();
    const renamed = [...renames].slice(0, placeholders);
    const extra = names.slice(renamed.length);
    this.submitting.set(true);
    this.errorMessage.set(null);
    try {
      for (const [teamId, name] of renamed) {
        await this.teamsApi.renameTeam(organizationId, tournamentId, teamId, name);
        this.teams.update((teams) =>
          teams.map((team) => (team.id === teamId ? { ...team, name } : team)),
        );
      }
      // The Calendrier step's cards were preloaded with the old names.
      const newNames = new Map(renamed);
      const rename = <T extends { id: string; name: string } | null>(team: T): T =>
        team && newNames.has(team.id) ? { ...team, name: newNames.get(team.id)! } : team;
      this.matches.update(
        (matches) =>
          matches?.map((match) => ({
            ...match,
            homeTeam: rename(match.homeTeam),
            awayTeam: rename(match.awayTeam),
          })) ?? null,
      );
      for (const name of extra) {
        const team = await this.teamsApi.createTeam(organizationId, tournamentId, {
          name,
          categoryId,
          divisionId: this.divisionsAsSeparateCompetitions()
            ? (this.selectedCompetition()?.divisionId ?? undefined)
            : this.newTeamDivisionId() || undefined,
        });
        this.teams.update((teams) => [
          ...teams,
          {
            id: team.id,
            name: team.name,
            logoUrl: team.logoUrl,
            categoryId: team.categoryId,
            divisionId: team.divisionId,
          },
        ]);
      }
      this.pastedNames.set('');
    } catch {
      this.errorMessage.set('organizer.wizard.teams.errorPaste');
    } finally {
      this.submitting.set(false);
    }
  }

  private resetTeamInput(): void {
    this.teamInput.set('');
    this.teamClubId.set('');
    this.teamClubLogo.set(null);
    this.clubSearch.clear();
  }

  protected startEditTeam(index: number): void {
    const team = this.teams()[index];
    if (!team || this.submitting()) {
      return;
    }
    this.editingTeamIndex.set(index);
    this.editTeamName.set(team.name);
    this.editTeamDivisionId.set(team.divisionId ?? '');
  }

  protected cancelEditTeam(): void {
    this.editingTeamIndex.set(null);
    this.editTeamName.set('');
    this.editTeamDivisionId.set('');
  }

  /**
   * Renames the row being edited -- locally in create mode (the queue is only
   * sent at "Suivant"), through the API in edit mode. The club link and its
   * logo stay: "ET.S Milloise U13" is still that club.
   */
  protected async saveEditTeam(): Promise<void> {
    const index = this.editingTeamIndex();
    const team = index === null ? undefined : this.teams()[index];
    const name = this.editTeamName().trim();
    if (index === null || !team || this.submitting()) {
      return;
    }
    if (!name) {
      this.cancelEditTeam();
      return;
    }
    const nameChanged = name !== team.name;
    const divisionId = this.editTeamDivisionId() || null;
    const divisionChanged = divisionId !== (team.divisionId ?? null);
    if (!nameChanged && !divisionChanged) {
      this.cancelEditTeam();
      return;
    }

    if (this.mode() === 'edit' && team.id) {
      const organizationId = this.organizationId;
      const tournamentId = this.tournamentId;
      if (!organizationId || !tournamentId) {
        return;
      }
      this.submitting.set(true);
      this.errorMessage.set(null);
      let renameSaved = false;
      let failedField: 'rename' | 'division' = 'rename';
      try {
        if (nameChanged) {
          await this.teamsApi.renameTeam(organizationId, tournamentId, team.id, name);
          renameSaved = true;
        }
        if (divisionChanged) {
          failedField = 'division';
          await this.teamsApi.updateTeamDivision(organizationId, tournamentId, team.id, divisionId);
        }
      } catch {
        this.errorMessage.set(
          failedField === 'rename'
            ? 'organizer.wizard.teams.errorRename'
            : 'organizer.wizard.teams.errorDivision',
        );
        // The rename may have succeeded before a division update failed.
        // Reflect that partial save and keep the edit form open so the
        // division draft can be retried without renaming the team again.
        if (renameSaved) {
          this.updateVisibleTeam(team, name, team.divisionId ?? null);
          this.updateTeamNamesInMatches(team.id, name);
        }
        return;
      } finally {
        this.submitting.set(false);
      }
      if (nameChanged) this.updateTeamNamesInMatches(team.id, name);
      this.updateVisibleTeam(team, name, divisionId);
      this.cancelEditTeam();
      await this.reloadTeamsForSelectedCompetition();
      return;
    }

    const updatedTeam = { ...team, name, divisionId };
    const currentKey = this.selectedCompetitionKey();
    const targetKey =
      this.divisionsAsSeparateCompetitions() && team.categoryId
        ? `${team.categoryId}|${divisionId ?? 'none'}`
        : currentKey;
    const updatedRows = this.teams().map((row, i) => (i === index ? updatedTeam : row));
    this.teams.set(updatedRows);
    if (this.mode() === 'create') {
      // Draft rows follow their selected competition so they remain visible
      // when the organizer moves between division-filtered lists.
      for (const [key, rows] of this.queuedTeamsByScope) {
        this.queuedTeamsByScope.set(
          key,
          rows.filter((row) => row !== team),
        );
      }
      if (targetKey === currentKey) {
        this.queuedTeamsByScope.set(currentKey, updatedRows);
      } else {
        const currentRows = updatedRows.filter((_, i) => i !== index);
        this.teams.set(currentRows);
        this.queuedTeamsByScope.set(currentKey, currentRows);
        this.queuedTeamsByScope.set(targetKey, [
          ...(this.queuedTeamsByScope.get(targetKey) ?? []),
          updatedTeam,
        ]);
      }
    }
    this.cancelEditTeam();
  }

  private updateTeamNamesInMatches(teamId: string, name: string): void {
    // The Calendrier step's cards were preloaded with the old name.
    const rename = <T extends { id: string; name: string } | null>(team: T): T =>
      team && team.id === teamId ? { ...team, name } : team;
    this.matches.update(
      (matches) =>
        matches?.map((match) => ({
          ...match,
          homeTeam: rename(match.homeTeam),
          awayTeam: rename(match.awayTeam),
        })) ?? null,
    );
  }

  private updateVisibleTeam(team: WizardTeam, name: string, divisionId: string | null): void {
    const scope = this.selectedCompetition();
    const remainsVisible =
      !this.divisionsAsSeparateCompetitions() ||
      (scope?.categoryId === team.categoryId && (scope?.divisionId ?? null) === divisionId);
    this.teams.update((rows) => {
      if (!remainsVisible) return rows.filter((row) => row.id !== team.id);
      return rows.map((row) => (row.id === team.id ? { ...row, name, divisionId } : row));
    });
  }

  private async reloadTeamsForSelectedCompetition(): Promise<void> {
    const key = this.selectedCompetitionKey();
    const scope = this.selectedCompetition();
    if (!scope) return;
    if (this.mode() === 'create') {
      this.teams.set(this.queuedTeamsByScope.get(key) ?? this.teams());
      return;
    }
    if (!this.organizationId || !this.tournamentId) return;
    const requestGeneration = ++this.teamScopeRequestGeneration;
    try {
      const loaded = await this.teamsApi.listTeams(
        this.organizationId,
        this.tournamentId,
        scope.categoryId,
        this.divisionsAsSeparateCompetitions() ? (scope.divisionId ?? 'none') : undefined,
      );
      if (
        requestGeneration !== this.teamScopeRequestGeneration ||
        key !== this.selectedCompetitionKey()
      ) {
        return;
      }
      this.teams.set(
        loaded.map((row) => ({
          id: row.id,
          name: row.name,
          logoUrl: row.logoUrl,
          divisionId: row.divisionId,
          categoryId: row.categoryId,
        })),
      );
    } catch {
      if (
        requestGeneration === this.teamScopeRequestGeneration &&
        key === this.selectedCompetitionKey()
      ) {
        this.errorMessage.set('organizer.wizard.teams.errorAdd');
      }
    }
  }

  /** Create mode just drops it from the local queue (never existed server-side yet); edit mode deletes the real team. */
  protected async removeTeam(index: number): Promise<void> {
    const team = this.teams()[index];
    if (!team || this.submitting()) {
      return;
    }
    if (this.mode() === 'edit' && team.id) {
      const organizationId = this.organizationId;
      const tournamentId = this.tournamentId;
      if (!organizationId || !tournamentId) {
        return;
      }
      this.submitting.set(true);
      this.errorMessage.set(null);
      try {
        await this.teamsApi.removeTeam(organizationId, tournamentId, team.id);
      } catch {
        this.errorMessage.set('organizer.wizard.teams.errorRemove');
        return;
      } finally {
        this.submitting.set(false);
      }
    }
    this.teams.update((teams) => teams.filter((_, i) => i !== index));
    this.cancelEditTeam();
  }

  protected selectFormat(format: WizardStructureFormat): void {
    this.format.set(format);
    this.saveStructureDraft(this.selectedCompetitionKey());
  }

  protected selectVisibility(listed: boolean): void {
    this.isListed.set(listed);
  }

  protected canAdvance(): boolean {
    switch (this.step()) {
      case 1:
        return (
          this.categoryDraftsValid() &&
          !this.organizerClubMissing() &&
          this.name().trim().length > 0 &&
          this.sportId() !== '' &&
          this.gameFormat() !== '' &&
          this.startDate() !== ''
        );
      case 2:
        // The "≥3 teams" nudge only makes sense while building a tournament
        // from scratch -- an existing one may legitimately have any team
        // count already (or the organizer may just be here to remove one).
        return this.mode() === 'edit' || this.teams().length >= 3;
      case 3:
        // A structure still to generate: every field filled, and a valid one.
        if (this.structureSummary() || this.format() !== 'pools-knockout') {
          return true;
        }
        return (
          this.presetTiers().every((tier) => Number(tier.qualifiersPerPool) > 0) &&
          (!this.bestOfPositionEnabled() ||
            (Number(this.bestPosition()) > 0 && Number(this.bestCount()) > 0)) &&
          this.structureError() === null
        );
      default:
        return true;
    }
  }

  /** Edit mode only -- all data is already loaded, so the rail can jump straight to any step instead of forcing the linear create-mode walk. n is a plain number here (the rail's own [1,2,3,4,5] template array, same as stepNumber's own comment on why the rail stays untyped as WizardStep) rather than the narrower WizardStep union. */
  protected goToStep(n: number): void {
    if (this.mode() !== 'edit' || this.submitting() || this.initializing()) {
      return;
    }
    this.step.set(n as 1 | 2 | 3 | 4 | 5);
  }

  protected async prevStep(): Promise<void> {
    const current = this.step();
    if (current === 'done') {
      return;
    }
    if (current === 1) {
      await this.backToList();
      return;
    }
    this.step.set((current - 1) as 1 | 2 | 3 | 4);
  }

  protected async nextStep(): Promise<void> {
    const current = this.step();
    if (current === 'done' || !this.canAdvance() || this.submitting()) {
      return;
    }
    this.errorMessage.set(null);
    this.errorDetail.set(null);
    this.submitting.set(true);
    try {
      if (current === 1) {
        await this.submitInfos();
      } else if (current === 2 && this.mode() === 'create') {
        // Edit mode: Équipes already commits every add/remove immediately
        // (see addTeam()/removeTeam()), nothing left to do here.
        await this.submitTeams();
      } else if (current === 3 && !this.structureSummary()) {
        // Edit mode with a structure already generated: read-only summary,
        // nothing to submit (see the template's own guard).
        await this.submitStructure();
      } else if (current === 5) {
        // Already published (edit mode): this is "Republier" -- same
        // publish() call, which charges only if the changes need it.
        this.republished.set(this.isRepublish());
        await this.submitPublish();
        return;
      }
      this.step.set((current + 1) as 2 | 3 | 4 | 5);
    } catch (error) {
      if (error instanceof PublishStageError) {
        this.errorMessage.set(error.key);
        this.errorDetail.set(describeError(error.origin) || null);
      } else {
        this.errorMessage.set('organizer.wizard.errorGeneric');
      }
    } finally {
      this.submitting.set(false);
    }
  }

  private async submitInfos(): Promise<void> {
    const organizationId = this.organizationId;
    if (!organizationId) {
      throw new Error('No organization');
    }
    if (this.mode() === 'edit') {
      await this.submitInfosEdit(organizationId);
      return;
    }
    // theme is intentionally NOT sent here -- apps/api rejects a non-default
    // theme at creation time for tournaments that aren't past the free
    // tier yet (team count, or an active subscription -- see
    // PremiumFeaturesStatus), with an error that literally says "create
    // with the default theme first, then customize". Applied as a
    // best-effort follow-up PATCH below instead, same pattern as the logo
    // upload right after it: a rejected customization shouldn't block
    // tournament creation over a color choice.
    let tournamentId = this.tournamentId;
    if (!tournamentId) {
      const tournament = await this.tournamentsApi.createTournament(organizationId, {
        name: this.name().trim(),
        sportId: this.sportId(),
        isOnline: this.isOnline(),
        startDate: this.startDate(),
        organizerClubId: this.organizerClubToSave() || undefined,
        format: this.gameFormat(),
      });
      tournamentId = tournament.id;
      this.tournamentId = tournamentId;
      this.competitionOrder.set(this.readCompetitionOrder());
    }
    void this.loadRegistrationSettings();
    this.scheduleDate.set(this.startDate());
    if (this.theme() !== DEFAULT_THEME) {
      try {
        await this.tournamentsApi.updateTournament(organizationId, tournamentId, {
          theme: this.theme(),
        });
      } catch {
        this.theme.set(DEFAULT_THEME);
      }
    }
    await this.saveCategoryDrafts(organizationId, tournamentId);
    const logo = this.logoFile();
    if (logo) {
      // Best-effort -- a rejected upload (e.g. free-tier gate, see
      // PremiumFeaturesStatus) shouldn't block the wizard from continuing.
      try {
        await this.tournamentsApi.uploadLogo(organizationId, tournamentId, logo);
      } catch {
        // Intentionally swallowed -- see comment above.
      }
    }
    await this.saveHeaderBackground(organizationId, tournamentId);
  }

  private async saveCategoryDrafts(organizationId: string, tournamentId: string): Promise<void> {
    const drafts = this.categoryDrafts();
    if (!this.categoryDraftsValid()) {
      throw new Error('Every category and division needs a name.');
    }
    for (let i = 0; i < drafts.length; i++) {
      let category = drafts[i];
      const categoryName = category.name.trim();
      if (category.id) {
        const saved = await this.creationApi.updateCategory(
          organizationId,
          tournamentId,
          category.id,
          { name: categoryName, position: i },
        );
        category = {
          ...category,
          ...saved,
          localKey: category.localKey,
          divisions: category.divisions,
        };
      } else {
        const saved = await this.creationApi.createCategory(
          organizationId,
          tournamentId,
          categoryName,
          {
            registrationFeeCents: category.registrationFeeCents ?? undefined,
            registrationFeeCurrency: category.registrationFeeCurrency ?? undefined,
          },
        );
        category = {
          ...category,
          ...saved,
          localKey: category.localKey,
          divisions: category.divisions,
        };
        this.categoryDrafts.update((items) =>
          items.map((item) => (item.localKey === category.localKey ? category : item)),
        );
      }
      const savedDivisions = [...category.divisions];
      for (let j = 0; j < savedDivisions.length; j++) {
        let division = savedDivisions[j];
        if (division.id) {
          const saved = await this.creationApi.updateDivision(
            organizationId,
            tournamentId,
            division.id,
            { name: division.name.trim(), position: j },
          );
          division = { ...division, ...saved, localKey: division.localKey };
          savedDivisions[j] = division;
        } else {
          const saved = await this.creationApi.createDivision(
            organizationId,
            tournamentId,
            category.id!,
            { name: division.name.trim(), position: j },
          );
          division = { ...division, ...saved, localKey: division.localKey };
          savedDivisions[j] = division;
          const key = category.localKey;
          this.categoryDrafts.update((items) =>
            items.map((item) =>
              item.localKey === key
                ? {
                    ...item,
                    divisions: item.divisions.map((d) =>
                      d.localKey === division.localKey ? division : d,
                    ),
                  }
                : item,
            ),
          );
        }
      }
      category = { ...category, divisions: savedDivisions };
      this.categoryDrafts.update((items) =>
        items.map((item) => (item.localKey === category.localKey ? category : item)),
      );
    }
    const first = this.categoryDrafts().find((item) => item.id);
    this.categoryId = first?.id ?? null;
    const selectedExists = this.competitionOptions().some(
      (option) => option.value === this.selectedCompetitionKey(),
    );
    if (!selectedExists && this.competitionOptions()[0])
      this.selectedCompetitionKey.set(this.competitionOptions()[0].value);
    await this.tournamentsApi.updateTournament(organizationId, tournamentId, {
      divisionsAsSeparateCompetitions: this.divisionsAsSeparateCompetitions(),
    });
  }

  /** Edit mode's Infos step -- PATCH instead of POST, no category to (re-)create, logo upload replaces the existing one (already idempotent server-side). */
  private async submitInfosEdit(organizationId: string): Promise<void> {
    const tournamentId = this.tournamentId;
    if (!tournamentId) {
      throw new Error('Wizard state not initialized');
    }
    const startDate = this.startDate();
    await this.tournamentsApi.updateTournament(organizationId, tournamentId, {
      name: this.name().trim(),
      sportId: this.sportId(),
      isOnline: this.isOnline(),
      startDate,
      format: this.gameFormat(),
      divisionsAsSeparateCompetitions: this.divisionsAsSeparateCompetitions(),
      organizerClubId: this.organizerClubToSave(),
      ...(this.loadedEndDate && this.loadedEndDate < startDate ? { endDate: startDate } : {}),
    });
    await this.saveCategoryDrafts(organizationId, tournamentId);
    const venue = this.existingVenue;
    const venueName = this.venueName().trim();
    const venueAddress = this.venueAddress();
    if (
      venue &&
      !this.isOnline() &&
      venueName &&
      (venueName !== venue.name || (venueAddress && venueAddress !== venue.address))
    ) {
      await this.creationApi.updateVenue(organizationId, tournamentId, venue.id, {
        name: venueName,
        ...(venueAddress && { address: venueAddress }),
      });
      this.existingVenue = { ...venue, name: venueName, address: venueAddress ?? venue.address };
    }
    // Sent separately from the core fields above -- a theme change can be
    // rejected on its own (still free tier, see PremiumFeaturesStatus), and
    // that shouldn't take a plain rename/sport change down with it.
    try {
      await this.tournamentsApi.updateTournament(organizationId, tournamentId, {
        theme: this.theme(),
      });
    } catch {
      // Best-effort, same reasoning as the create-mode path.
    }
    const logo = this.logoFile();
    if (logo) {
      try {
        await this.tournamentsApi.uploadLogo(organizationId, tournamentId, logo);
      } catch {
        // Best-effort, same reasoning as the create-mode path above.
      }
    }
    await this.saveHeaderBackground(organizationId, tournamentId);
  }

  private async submitTeams(): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    const categoryId = this.categoryId;
    if (!organizationId || !tournamentId || !categoryId) {
      throw new Error('Wizard state not initialized');
    }
    const queued = [...this.queuedTeamsByScope.values()].flat().concat(this.teams());
    for (const team of new Map(
      queued.map((team) => [
        `${team.categoryId ?? categoryId}|${team.divisionId ?? 'none'}|${team.name}|${team.externalClubId ?? ''}`,
        team,
      ]),
    ).values()) {
      const scopeCategoryId = team.categoryId ?? categoryId;
      if (!scopeCategoryId) continue;
      await this.teamsApi.createTeam(organizationId, tournamentId, {
        name: team.name,
        categoryId: scopeCategoryId,
        divisionId: team.divisionId ?? undefined,
        externalClubId: team.externalClubId ?? undefined,
      });
    }
  }

  private async submitStructure(): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    const categoryId = this.categoryId;
    const scope = this.selectedCompetition();
    if (!organizationId || !tournamentId || !categoryId) {
      throw new Error('Wizard state not initialized');
    }
    const result = await this.creationApi.createStructurePreset(
      organizationId,
      tournamentId,
      categoryId,
      this.structureOptions(this.teams().length),
      this.divisionsAsSeparateCompetitions() ? (scope?.divisionId ?? undefined) : undefined,
    );
    this.groupPhaseId = result.groupPhaseId;
    const key = this.selectedCompetitionKey();
    this.groupPhaseIdsByScope.set(key, result.groupPhaseId);
    const summary = this.newStructureSummary();
    this.structureSummariesByScope.set(key, summary);
    this.markStructured(key, true);
    this.structureSummary.set(summary);
    this.saveStructureDraft(key);
    if (this.structureApplyToOthers() && this.competitionOptions().length > 1) {
      await this.applyStructureToOthers(organizationId, tournamentId, key);
    }
  }

  /** « Même structure pour les autres catégories / divisions » (step 3). */
  protected readonly structureApplyToOthers = signal(false);
  /** What the last « même structure » did, shown under the summary. */
  protected readonly structureOthersReport = signal<string | null>(null);

  private newStructureSummary(): string {
    const summaryKey =
      this.format() === 'knockout-only'
        ? 'organizer.wizard.structure.summary.knockoutOnly'
        : this.format() === 'league'
          ? 'organizer.wizard.structure.summary.pools'
          : 'organizer.wizard.structure.summary.poolsKnockout';
    return this.transloco.translate(
      summaryKey,
      { count: this.format() === 'league' ? 1 : this.poolCount() },
      this.transloco.getActiveLang(),
    );
  }

  /**
   * The structure just generated, for every other competition without one,
   * each with its own teams (those not in a pool yet).
   */
  private async applyStructureToOthers(
    organizationId: string,
    tournamentId: string,
    currentKey: string,
  ): Promise<void> {
    const lang = this.transloco.getActiveLang();
    const applied: string[] = [];
    const notes: string[] = [];
    for (const option of this.competitionOptions()) {
      if (option.value === currentKey) continue;
      const [categoryId, divisionKey] = option.value.split('|');
      const divisionId = divisionKey === 'none' ? null : divisionKey;
      const separated = this.divisionsAsSeparateCompetitions();
      try {
        const [phases, teams] = await Promise.all([
          this.creationApi.listPhases(organizationId, tournamentId, categoryId),
          this.structureApi.listTeams(
            organizationId,
            tournamentId,
            categoryId,
            separated ? divisionId : undefined,
          ),
        ]);
        const hasStructure = phases.some(
          (phase) => !phase.isSeedPhase && (!separated || phase.divisionId === divisionId),
        );
        if (hasStructure) continue; // already structured: left as is
        const teamCount = teams.filter((team) => team.groupId === null).length;
        if (teamCount < 2) {
          notes.push(
            this.transloco.translate(
              'organizer.wizard.structure.othersNotEnoughTeams',
              { name: option.label },
              lang,
            ),
          );
          continue;
        }
        const result = await this.creationApi.createStructurePreset(
          organizationId,
          tournamentId,
          categoryId,
          this.structureOptions(teamCount),
          separated ? (divisionId ?? undefined) : undefined,
        );
        const summary = this.newStructureSummary();
        this.groupPhaseIdsByScope.set(option.value, result.groupPhaseId);
        this.structureSummariesByScope.set(option.value, summary);
        this.markStructured(option.value, true);
        this.saveStructureDraft(option.value);
        applied.push(option.label);
      } catch (error) {
        const reason =
          error instanceof HttpErrorResponse &&
          typeof (error.error as { message?: unknown })?.message === 'string'
            ? (error.error as { message: string }).message
            : this.transloco.translate('organizer.wizard.structure.othersGenericError', {}, lang);
        notes.push(
          this.transloco.translate(
            'organizer.wizard.structure.othersFailed',
            { name: option.label, reason },
            lang,
          ),
        );
      }
    }
    this.structureApplyToOthers.set(false);
    // The wizard moves on to the calendar right after: say it there too.
    if (applied.length)
      this.snackbar.success(
        this.transloco.translate(
          'organizer.wizard.structure.othersApplied',
          { names: applied.join(', ') },
          lang,
        ),
      );
    if (notes.length) this.snackbar.error(notes.join(' '));
    this.structureOthersReport.set(
      [
        ...(applied.length
          ? [
              this.transloco.translate(
                'organizer.wizard.structure.othersApplied',
                { names: applied.join(', ') },
                lang,
              ),
            ]
          : []),
        ...notes,
      ].join(' ') || null,
    );
  }

  /** The step-3 form, for `teamCount` teams. */
  private structureOptions(teamCount: number): StructurePresetOptions {
    return {
      format: this.format(),
      teamCount,
      poolCount: Number(this.poolCount()) || 1,
      qualifiersPerPool: Number(this.qualifiersPerPool()) || 1,
      ...(this.multiTier() && {
        tiers: this.tiers().map((tier, index) => ({
          name: tier.name.trim() || this.tierName(index),
          qualifiersPerPool: Number(tier.qualifiersPerPool),
        })),
      }),
      ...(this.bestOfPositionEnabled() && {
        bestOfPosition: {
          position: Number(this.bestPosition()),
          bestCount: Number(this.bestCount()),
        },
      }),
    };
  }

  // « Générer tout le tournoi »: every category (and division) at once,
  // taking turns on every field, knockouts after the pools and this break.
  // Offered as soon as there is more than one competition.
  protected readonly fullScheduleAvailable = computed(() => this.competitionOptions().length > 1);
  /**
   * Calendrier: « Tous » (first option of its select, the default) shows the
   * whole event -- every category's matches on the board, generation of the
   * whole tournament in the order below. Only with more than one competition.
   */
  private readonly calendarAll = signal(true);
  protected readonly showingAll = computed(
    () => this.calendarAll() && this.fullScheduleAvailable(),
  );
  /** Whole tournament (« Tous »), or the selected category alone. */
  protected readonly generationScope = computed<'tournament' | 'category'>(() =>
    this.showingAll() ? 'tournament' : 'category',
  );
  protected readonly calendarOptions = computed<SelectOption[]>(() => {
    const options = this.competitionOptions();
    if (options.length < 2) return options;
    return [
      {
        value: CALENDAR_ALL,
        label: this.transloco.translate('organizer.wizard.calendar.allCompetitions'),
      },
      ...options,
    ];
  });
  protected readonly calendarValue = computed(() =>
    this.showingAll() ? CALENDAR_ALL : this.selectedCompetitionKey(),
  );

  /** The Calendrier select: « Tous », or one competition (shared with the other steps). */
  protected async selectCalendarScope(value: string): Promise<void> {
    if (value === CALENDAR_ALL) {
      if (this.showingAll()) return;
      this.calendarAll.set(true);
      await this.loadCalendar();
      return;
    }
    const wasAll = this.showingAll();
    this.calendarAll.set(false);
    if (value !== this.selectedCompetitionKey()) {
      await this.selectCompetition(value);
    } else if (wasAll) {
      await this.loadCalendarForScope(value);
    }
  }

  /** Reloads what the Calendrier shows: the whole event, or the selected competition. */
  private async loadCalendar(): Promise<void> {
    if (this.showingAll()) {
      await this.loadCalendarAll();
    } else {
      await this.loadCalendarForScope(this.selectedCompetitionKey());
    }
  }

  /** « Tous »: every competition's pool matches (the board then loads all phases). */
  private async loadCalendarAll(): Promise<void> {
    this.resetCalendarSettings();
    this.boardFields.set([]);
    this.boardPhases.set([]);
    this.boardSlots.set(new Map());
    this.boardMatches.set([]);
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    if (!organizationId || !tournamentId) return;
    await this.refreshUnassignedTeams();
    await this.loadAllStructures();
    if (!this.showingAll()) return;
    const phaseIds = [
      ...new Set(
        this.competitionOptions()
          .map((option) => this.groupPhaseIdsByScope.get(option.value))
          .filter((id): id is string => !!id),
      ),
    ];
    const matches = (
      await Promise.all(
        phaseIds.map((id) => this.creationApi.listMatches(organizationId, tournamentId, id)),
      )
    ).flat();
    if (!this.showingAll() || matches.length === 0) return;
    this.matches.set(matches);
    this.applyCalendarSettingsFrom(matches);
  }
  /** The organizer's turn order of categories (option values), remembered per tournament. */
  private readonly competitionOrder = signal<string[]>(this.readCompetitionOrder());
  protected readonly orderedCompetitions = computed(() => {
    // Only what has a structure: an empty "no division" scope (every team
    // placed in a division) has nothing to schedule.
    const structured = this.structuredScopes();
    const options = this.competitionOptions().filter((option) => structured.has(option.value));
    const order = this.competitionOrder();
    const known = order
      .map((value) => options.find((option) => option.value === value))
      .filter((option): option is SelectOption => option !== undefined);
    return [...known, ...options.filter((option) => !order.includes(option.value))];
  });
  protected readonly selectedCompetitionLabel = computed(
    () =>
      this.competitionOptions().find((option) => option.value === this.selectedCompetitionKey())
        ?.label ?? '',
  );
  /** Set while asking to empty the calendar (of the chosen scope). */
  protected readonly resetConfirm = signal(false);

  /** "categoryId|divisionId" keys the API expects: the order, or the selected one. */
  private generationCompetitions(): string[] {
    const toKey = (value: string) => value.replace(/\|none$/, '|');
    if (!this.fullScheduleAvailable() || this.generationScope() === 'category') {
      return [toKey(this.selectedCompetitionKey())];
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
      // Storage unavailable: the order still holds until the wizard is left.
    }
  }

  private orderStorageKey(): string {
    return `tournarena.scheduleOrder.${this.tournamentId ?? 'new'}`;
  }

  private readCompetitionOrder(): string[] {
    try {
      const saved = JSON.parse(localStorage.getItem(this.orderStorageKey()) ?? '[]') as unknown;
      return Array.isArray(saved)
        ? saved.filter((value): value is string => typeof value === 'string')
        : [];
    } catch {
      return [];
    }
  }

  /** « Vider le calendrier »: asks first -- scores are lost too. */
  protected resetSchedule(): void {
    this.overwriteConfirm.set(null);
    this.resetConfirm.set(true);
  }

  /** Empties the whole tournament, or the selected category -- pools and knockouts alike. */
  protected async confirmResetSchedule(): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    this.resetConfirm.set(false);
    if (!organizationId || !tournamentId) {
      return;
    }
    this.errorMessage.set(null);
    try {
      const wholeTournament =
        this.fullScheduleAvailable() && this.generationScope() === 'tournament';
      await this.creationApi.resetFullSchedule(
        organizationId,
        tournamentId,
        wholeTournament ? undefined : this.generationCompetitions(),
      );
      this.matches.set(null);
      await this.loadCalendar();
    } catch {
      this.errorMessage.set('organizer.wizard.calendar.resetError');
    }
  }
  protected readonly breakBetweenPhasesMinutes = signal('15');
  /** « Faire tourner les équipes sur tous les terrains ». */
  protected readonly balanceFields = signal(true);
  /** Set while asking to replace the existing calendar (what it holds). */
  protected readonly overwriteConfirm = signal<{ matches: number; played: number } | null>(null);

  /** Whole tournament, after the 409 SCHEDULE_EXISTS confirmation when one exists. */
  protected async generateFullSchedule(overwrite = false): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    if (!organizationId || !tournamentId || this.generatingSchedule()) {
      return;
    }
    this.generatingSchedule.set(true);
    this.errorMessage.set(null);
    this.overwriteConfirm.set(null);
    try {
      const fieldIds = await this.creationApi.ensureFields(
        organizationId,
        tournamentId,
        this.isOnline() ? 'En ligne' : this.venueName().trim() || 'Lieu principal',
        Math.max(1, Number.parseInt(this.fieldCount(), 10) || 1),
        this.isOnline() ? null : this.venueAddress(),
      );
      const start = new Date(`${this.scheduleDate()}T${this.scheduleTime() || '09:00'}`);
      const matchDuration = Number.parseInt(this.matchDurationMinutes(), 10);
      const breakDuration = Number.parseInt(this.breakDurationMinutes(), 10);
      await this.creationApi.generateFullSchedule(organizationId, tournamentId, {
        fieldIds,
        startDateTime: start.toISOString(),
        ...(matchDuration > 0 && { matchDurationMinutes: matchDuration }),
        ...(breakDuration >= 0 && { breakDurationMinutes: breakDuration }),
        breakBetweenPhasesMinutes: Math.max(
          0,
          Number.parseInt(this.breakBetweenPhasesMinutes(), 10) || 0,
        ),
        competitions: this.generationCompetitions(),
        balanceFields: this.balanceFields(),
        overwrite,
      });
      await this.loadCalendar();
    } catch (error) {
      const existing =
        error instanceof HttpErrorResponse && error.status === 409
          ? (error.error as { code?: string; matches?: number; played?: number } | null)
          : null;
      if (existing?.code === 'SCHEDULE_EXISTS') {
        this.overwriteConfirm.set({
          matches: existing.matches ?? 0,
          played: existing.played ?? 0,
        });
      } else {
        this.errorMessage.set('organizer.wizard.calendar.errorGeneric');
      }
    } finally {
      this.generatingSchedule.set(false);
    }
  }

  /** Manual trigger (step 4's own button, mirrors the mockup) rather than folded into nextStep() -- generating a calendar is itself the meaningful action on this step, "Suivant" only confirms it's done. */
  protected async generateSchedule(): Promise<void> {
    // Pools and knockouts in one go: the whole tournament in the chosen
    // order, or the selected category around the others' slots.
    await this.generateFullSchedule();
  }

  /** "On a 5 minutes de retard": moves every not-yet-played match of the tournament (categories share the fields). */
  protected async shiftSchedule(minutes: number): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    const scopeKey = this.calendarValue();
    if (!organizationId || !tournamentId || this.shiftingSchedule()) {
      return;
    }
    this.shiftingSchedule.set(true);
    this.errorMessage.set(null);
    try {
      await this.creationApi.shiftTournament(organizationId, tournamentId, minutes);
      if (scopeKey === this.calendarValue()) {
        await this.loadCalendar();
      }
    } catch {
      if (scopeKey === this.calendarValue()) {
        this.errorMessage.set('organizer.wizard.calendar.shiftError');
      }
    } finally {
      this.shiftingSchedule.set(false);
    }
  }

  /** Format doesn't create a pool phase to schedule (KNOCKOUT_ONLY) -- see tournament-creation.service.ts's comment on generateSchedule(). In edit mode format() may still be its unused default (the format picker never ran), so this checks the real preloaded groupPhaseId instead. */
  protected readonly hasSchedulableStructure = (): boolean =>
    this.mode() === 'edit'
      ? this.showingAll()
        ? this.competitionOptions().some((option) => !!this.groupPhaseIdsByScope.get(option.value))
        : this.groupPhaseId !== null
      : this.format() !== 'knockout-only';

  protected logoUrl(url: string | null | undefined): string | null {
    return this.assetUrl.resolve(url ?? null);
  }

  /**
   * "Poules · Tour N" header for a Calendrier-step match card, matching
   * apps/web's admin schedule.page.ts#roundDisplay -- deliberately simpler
   * than that method since this step only ever generates GROUP_STAGE
   * matches (see hasSchedulableStructure's own comment: KNOCKOUT_ONLY skips
   * this step entirely, and pools always precede any bracket in the other
   * two formats), so there's no knockout-round-name branch to handle and no
   * need to fetch the real phase/group entity just to read its type.
   * Reuses organizer.scores.poolsOption's "Poules" rather than adding a new
   * key for the same word.
   */
  protected matchHeaderLabel(match: MatchSummary): string {
    const lang = this.transloco.getActiveLang();
    const poolsLabel = this.transloco.translate('organizer.scores.poolsOption', {}, lang);
    const roundLabel = matchRoundLabel(
      { type: 'GROUP_STAGE', knockoutBracket: null },
      { round: match.round, isThirdPlaceMatch: false },
      'compact',
      lang as Parameters<typeof matchRoundLabel>[3],
    );
    return `${poolsLabel} · ${roundLabel}`;
  }

  private async submitPublish(): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    if (!organizationId || !tournamentId) {
      throw new Error('Wizard state not initialized');
    }
    try {
      await this.tournamentsApi.updateTournament(organizationId, tournamentId, {
        isListed: this.isListed(),
      });
    } catch (error) {
      throw new PublishStageError('organizer.wizard.publish.errorVisibility', error);
    }
    let result;
    try {
      result = await this.tournamentsApi.publish(organizationId, tournamentId);
    } catch (error) {
      throw new PublishStageError('organizer.wizard.publish.errorCheckout', error);
    }
    if (result.status === 'PENDING_PAYMENT') {
      if (this.storeBilling) {
        if (result.iapProductId) {
          // Real StoreKit purchase (App Review guideline 3.1.1) -- buy the
          // matching product via RevenueCat, then confirm it server-side.
          // The purchase call succeeding is never enough on its own: the
          // backend independently re-verifies against RevenueCat's own
          // records before actually publishing (same "never trust the
          // client" posture Stripe's own confirm/webhook pair already had).
          try {
            await this.iap.purchase(result.iapProductId);
          } catch (error) {
            if (error instanceof IapCancelledError) {
              // Organizer backed out of the native purchase sheet
              // themselves -- a normal outcome, not an error. Stay on the
              // Publication step exactly as it was; no 'done' navigation.
              return;
            }
            throw new PublishStageError(
              error instanceof Error && error.message.startsWith('IAP product not found')
                ? 'organizer.wizard.publish.errorProduct'
                : 'organizer.wizard.publish.errorPurchase',
              error,
            );
          }
          let published;
          try {
            published = await this.tournamentsApi.confirmPublicationPaymentViaIap(
              organizationId,
              tournamentId,
              result.iapProductId,
            );
          } catch (error) {
            throw new PublishStageError('organizer.wizard.publish.errorConfirm', error);
          }
          this.publishedTournamentName.set(published.name);
        } else {
          // No IAP product matches this exact amount (e.g. tier prices are
          // unset/0 in this environment) -- same fallback as before: the
          // 'done' step tells the organizer in plain, non-actionable text
          // to finish this from a browser on the web.
          this.paymentBlockedOnIos.set(true);
        }
      } else {
        // No deep-linking back into this app from Stripe's hosted checkout
        // (same limitation as PR 1's email verification link) -- opened in a
        // new tab/system browser so this app's own state survives, and the
        // 'done' step's copy says explicitly to finish payment there and
        // check back later rather than implying it happens automatically.
        window.open(result.checkoutUrl, '_blank', 'noopener');
        this.checkoutOpened.set(true);
      }
    } else {
      this.publishedTournamentName.set(result.name);
    }
    this.step.set('done');
  }

  /** Edit mode only, Publication step's footer action when currentStatus() is PUBLISHED -- doesn't route through the 'done' confirmation screen (its copy assumes a fresh publish) since the updated status badge on this same step already is the confirmation. */
  private async submitUnpublish(): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    if (!organizationId || !tournamentId) {
      throw new Error('Wizard state not initialized');
    }
    const tournament = await this.tournamentsApi.unpublish(organizationId, tournamentId);
    this.currentStatus.set(tournament.status);
  }

  private async loadPublicationQuote(): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    if (!organizationId || !tournamentId) {
      return;
    }
    this.publicationQuote.set(null);
    try {
      this.publicationQuote.set(
        await this.tournamentsApi.getPublicationQuote(organizationId, tournamentId),
      );
    } catch {
      // Best-effort hint only -- publish() itself still charges correctly.
    }
  }

  protected formatAmount(quote: PublicationQuote): string {
    return new Intl.NumberFormat(this.transloco.getActiveLang(), {
      style: 'currency',
      currency: quote.currency.toUpperCase(),
    }).format(quote.amountCents / 100);
  }

  /** Publication step, already-published tournament: secondary action next to "Republier". */
  /** Archive (close) or bring back the tournament -- the status block of the Publication step. */
  protected async setArchived(archived: boolean): Promise<void> {
    const organizationId = this.organizationId;
    const tournamentId = this.tournamentId;
    if (!organizationId || !tournamentId || this.submitting()) {
      return;
    }
    this.submitting.set(true);
    this.errorMessage.set(null);
    try {
      const tournament = archived
        ? await this.tournamentsApi.archive(organizationId, tournamentId)
        : await this.tournamentsApi.unarchive(organizationId, tournamentId);
      this.currentStatus.set(tournament.status);
    } catch {
      this.errorMessage.set('organizer.wizard.errorGeneric');
    } finally {
      this.submitting.set(false);
    }
  }

  /** The app's own Structure screen (pools, brackets, pairings). */
  protected async openStructure(): Promise<void> {
    if (this.tournamentId) {
      await this.router.navigateByUrl(`/organizer/tournaments/${this.tournamentId}/structure`);
    }
  }

  /** Publish / unpublish waits for a confirmation in a sheet, like on the web. */
  protected readonly publishConfirm = signal<'publish' | 'unpublish' | null>(null);

  protected confirmPublishAction(action: 'publish' | 'unpublish'): Promise<void> {
    this.publishConfirm.set(null);
    return action === 'publish' ? this.nextStep() : this.unpublish();
  }

  protected async unpublish(): Promise<void> {
    if (this.submitting()) {
      return;
    }
    this.submitting.set(true);
    this.errorMessage.set(null);
    try {
      await this.submitUnpublish();
    } catch {
      this.errorMessage.set('organizer.wizard.errorGeneric');
    } finally {
      this.submitting.set(false);
    }
  }

  /** Publication step's footer button label -- "Payer et publier" only makes sense for a genuine first publish; edit mode relabels it to match what the tap will actually do. */
  protected footerNextLabel(): string {
    if (this.step() !== 5) {
      return 'organizer.wizard.next';
    }
    if (this.mode() === 'edit') {
      if (this.currentStatus() === 'PUBLISHED') {
        return (this.publicationQuote()?.amountCents ?? 0) > 0
          ? 'organizer.wizard.publish.payAndRepublish'
          : 'organizer.wizard.publish.republish';
      }
      if (this.currentStatus() === 'UNPUBLISHED') {
        return 'organizer.wizard.publish.republish';
      }
    }
    const quote = this.publicationQuote();
    return quote && quote.amountCents === 0
      ? 'organizer.wizard.publish.publishFree'
      : 'organizer.wizard.payAndPublish';
  }

  // navigateRoot, not a plain forward navigation: Ionic keeps this page
  // alive in its stack otherwise, and reopening the same tournament from
  // the list then landed back on the stale 'done' screen instead of a
  // fresh wizard (only a page refresh got out of it).
  protected async backToList(): Promise<void> {
    await this.navController.navigateRoot('/organizer/tournaments', { animationDirection: 'back' });
  }
}

function toIsoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Default day for a new calendar -- same "tomorrow" the wizard always used. */
function tomorrowIsoDate(): string {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return toIsoDate(date);
}
