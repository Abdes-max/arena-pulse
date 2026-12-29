import {
  AGE_CATEGORIES,
  defaultGameFormat,
  gameFormatsFor,
  RECOMMENDED_HEADER_BACKGROUND,
  HeaderBackgroundPreset,
  headerBackgroundPresetOf,
  headerBackgroundPresetUrl,
  headerBackgroundPresetsFor,
  RegistrationSettings,
} from 'shared-models';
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
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  AddressSearchService,
  AssetUrlService,
  ClubSearchService,
  clubDirectorySport,
} from 'api-client';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import {
  AutocompleteField,
  Badge,
  BadgeStatus,
  Button,
  Select,
  SelectOption,
  TextField,
} from 'design-system';
import { LanguageService, ThemeService } from 'design-tokens';
import { AuthService } from '../../core/auth.service';
import {
  Category,
  LaunchPromoStatus,
  OrganizationSubscriptionStatus,
  PublicationOrder,
  PublicTheme,
  Sponsor,
  Sport,
  TournamentDetail,
  TournamentStatus,
  Venue,
} from '../../core/models';
import { OrganizationsService } from '../../core/organizations.service';
import { RegistrationsService } from '../../core/registrations.service';
import { SponsorsService } from '../../core/sponsors.service';
import { SportsService } from '../../core/sports.service';
import { THEME_MAP } from '../../core/theme-map';
import { TournamentsService } from '../../core/tournaments.service';
import { showErrorsInSnackbar } from '../../../core/error-snackbar';

const STATUS_TO_BADGE: Record<TournamentStatus, BadgeStatus> = {
  DRAFT: 'draft',
  PUBLISHED: 'published',
  UNPUBLISHED: 'unpublished',
  ARCHIVED: 'archived',
};

// Theme brand names are proper nouns, deliberately left untranslated (same
// call as everywhere else these 5 names appear -- landing page, docs).
// INK_SIGNAL is always free; the other four are gated by
// TournamentsService.assertPremiumFeaturesUnlocked (apps/api).
const THEME_CHOICES: readonly { value: PublicTheme; label: string }[] = [
  { value: 'INK_SIGNAL', label: 'Ink & Signal' },
  { value: 'PULSE_EMBER', label: 'Pulse Ember' },
  { value: 'NEON_COURT', label: 'Neon Court' },
  { value: 'FRESH_PITCH', label: 'Fresh Pitch' },
  { value: 'CRIMSON_CHARGE', label: 'Crimson Charge' },
];

// Reuses the same admin.tournamentList.status.* keys as TournamentListPage
// -- same statuses, same wording, no reason to duplicate the strings under
// a second namespace.
const STATUS_LABEL_KEYS: Record<TournamentStatus, string> = {
  DRAFT: 'admin.tournamentList.status.draft',
  PUBLISHED: 'admin.tournamentList.status.published',
  UNPUBLISHED: 'admin.tournamentList.status.unpublished',
  ARCHIVED: 'admin.tournamentList.status.archived',
};

import { gameFormatLabel } from 'shared-models';
@Component({
  selector: 'app-tournament-form-page',
  imports: [
    ReactiveFormsModule,
    AutocompleteField,
    Button,
    TextField,
    Select,
    Badge,
    RouterLink,
    TranslocoPipe,
  ],
  templateUrl: './tournament-form.page.html',
  // The creation-only setup block has its own sheet (component style budget).
  styleUrls: ['./tournament-form.page.scss', './tournament-form-setup.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TournamentFormPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly formBuilder = inject(FormBuilder);
  private readonly tournamentsService = inject(TournamentsService);
  private readonly organizationsService = inject(OrganizationsService);
  private readonly registrationsService = inject(RegistrationsService);
  private readonly sportsService = inject(SportsService);
  private readonly sponsorsService = inject(SponsorsService);
  private readonly authService = inject(AuthService);
  // Simple mode hides personalization and the long-form text/sponsor
  // sections -- see AuthService.simpleMode.
  protected readonly simpleMode = this.authService.simpleMode;
  private readonly themeService = inject(ThemeService);
  private readonly languageService = inject(LanguageService);
  private readonly transloco = inject(TranslocoService);
  private readonly assetUrl = inject(AssetUrlService);

  protected readonly organization = computed(() => this.authService.organizations()[0] ?? null);
  private readonly paramMap = toSignal(this.route.paramMap, {
    initialValue: this.route.snapshot.paramMap,
  });
  protected readonly tournamentId = computed(() => this.paramMap().get('tournamentId'));
  protected readonly isEditMode = computed(() => this.tournamentId() !== null);
  protected readonly statusBadge = STATUS_TO_BADGE;

  protected readonly loading = signal(true);
  protected readonly submitting = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  // Anomalies show in the red snackbar, not inline (see showErrorsInSnackbar).
  private readonly errorSnackbar = showErrorsInSnackbar(this.errorMessage);

  protected readonly sports = signal<Sport[]>([]);
  protected readonly sportOptions = computed<SelectOption[]>(() => {
    const lang = this.languageService.language();
    return [
      {
        value: '',
        label: this.transloco.translate('admin.tournamentForm.form.chooseSport', {}, lang),
        disabled: true,
      },
      ...this.sports().map((sport) => ({ value: sport.id, label: sport.name })),
    ];
  });

  // "Organisé par un club de <sport>": for sports with a club directory
  // (clubDirectorySport), the organizer can pick their club -- its crest
  // then becomes the tournament logo (TournamentsService, apps/api).
  private readonly selectedSportId = signal('');
  protected readonly selectedSportName = computed(
    () => this.sports().find((sport) => sport.id === this.selectedSportId())?.name ?? '',
  );
  private readonly organizerClubSport = computed(() =>
    clubDirectorySport(this.selectedSportName()),
  );
  protected readonly organizerClubAvailable = computed(() => this.organizerClubSport() !== null);
  private readonly formatValue = signal('');
  // The sport's formats, plus a format typed freely before the list existed.
  protected readonly formatOptions = computed<SelectOption[]>(() => {
    const formats = [...gameFormatsFor(this.selectedSportName())];
    const current = this.formatValue();
    if (current && !formats.includes(current)) {
      formats.unshift(current);
    }
    return formats.map((format) => ({
      value: format,
      label: gameFormatLabel(format, this.selectedSportName(), this.languageService.language()),
    }));
  });
  protected readonly organizerByClub = signal(false);
  protected readonly organizerClubId = signal('');
  protected readonly organizerClubLabel = signal('');
  protected readonly organizerClubQuery = signal('');
  protected readonly organizerClubSearch = inject(ClubSearchService).autocomplete(
    () => this.organizerClubSport() ?? 'football',
  );
  protected readonly organizerClubSuggestions = computed(() =>
    this.organizerClubSearch.suggestions().map((club) => ({
      label: club.name,
      detail: club.department
        ? this.transloco.translate(
            'admin.tournamentForm.form.organizerClub.department',
            { code: club.department },
            this.languageService.language(),
          )
        : [club.postalCode, club.city].filter(Boolean).join(' ') || undefined,
      imageUrl: this.assetUrl.resolve(club.logoUrl),
    })),
  );

  protected toggleOrganizerByClub(event: Event): void {
    this.organizerByClub.set((event.target as HTMLInputElement).checked);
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
    this.organizerClubQuery.set('');
    this.organizerClubSearch.clear();
  }

  protected unlinkOrganizerClub(): void {
    this.organizerClubId.set('');
    this.organizerClubLabel.set('');
  }

  // The club only applies while its sport still has a directory and the
  // box is ticked; a club of another sport (sport changed since) is dropped.
  private organizerClubToSave(): string {
    const id = this.organizerClubId();
    const sport = this.organizerClubSport();
    if (!this.organizerByClub() || !id || !sport) {
      return '';
    }
    const idSport = id.startsWith('fff:') ? 'football' : id.split(':')[1];
    return idSport === sport ? id : '';
  }
  // Choosing a non-default theme is a premium touch (see
  // TournamentsService.assertPremiumFeaturesUnlocked, apps/api) -- the
  // default itself always stays selectable, the other four disable
  // themselves in the "Personnalisation" panel's theme grid once locked
  // rather than disappearing, so the organizer still sees what's on offer
  // (and exactly which plan unlocks it, via the persistent hint below the
  // grid) instead of it looking like the feature doesn't exist.
  protected readonly themeChoices = computed(() => {
    const locked = !this.premiumUnlocked();
    return THEME_CHOICES.map((theme) => ({
      ...theme,
      cssName: THEME_MAP[theme.value],
      locked: locked && theme.value !== 'INK_SIGNAL',
    }));
  });

  protected readonly currentThemeLabel = computed(() => {
    const value = this.selectedTheme();
    return THEME_CHOICES.find((theme) => theme.value === value)?.label ?? value;
  });

  // Logo + theme used to be two separate controls (a file input and an
  // <ap-select>); now both live behind a single "Personnalisation" trigger
  // that opens this panel, so the organizer previews the actual theme
  // palettes (via each card's own [data-theme] attribute, see the .scss)
  // side by side instead of picking a name off a dropdown blind.
  protected readonly personalizationOpen = signal(false);
  protected readonly tournament = signal<TournamentDetail | null>(null);

  // Ready-made header backgrounds (shared-models' HEADER_BACKGROUND_PRESETS),
  // picked with one click; "Autre" stays the premium photo upload.
  // The selected theme's matching preset comes first, flagged "Recommandé".
  protected readonly headerBackgroundPresets = computed(() =>
    headerBackgroundPresetsFor(this.selectedTheme()),
  );
  protected readonly recommendedHeaderBackground = computed(
    () => RECOMMENDED_HEADER_BACKGROUND[this.selectedTheme()],
  );
  protected readonly headerBackgroundPresetUrl = headerBackgroundPresetUrl;
  protected readonly selectedHeaderBackgroundPreset = computed(() =>
    headerBackgroundPresetOf(this.tournament()?.headerBackgroundUrl),
  );
  protected readonly hasCustomHeaderBackground = computed(
    () => !!this.tournament()?.headerBackgroundUrl && !this.selectedHeaderBackgroundPreset(),
  );
  protected readonly categories = signal<Category[]>([]);
  protected readonly venues = signal<Venue[]>([]);

  // Inline rename of a category, a venue (name + address via the address
  // search) or a field -- one at a time.
  protected readonly editing = signal<{ kind: 'category' | 'venue' | 'field'; id: string } | null>(
    null,
  );
  protected readonly editDraft = signal('');
  /** Address picked in the venue search while editing; undefined = keep the current one. */
  private readonly editAddress = signal<string | undefined>(undefined);
  protected readonly editVenueSearch = inject(AddressSearchService).autocomplete(() =>
    this.languageService.language(),
  );
  protected readonly sponsors = signal<Sponsor[]>([]);
  protected readonly publicationOrders = signal<PublicationOrder[]>([]);
  protected readonly publicationOrdersLoading = signal(true);
  protected readonly printingOrder = signal<PublicationOrder | null>(null);

  protected readonly isArchived = computed(() => this.tournament()?.status === 'ARCHIVED');

  // Custom theme + tournament logo are premium touches (see
  // TournamentsService.assertPremiumFeaturesUnlocked, apps/api) --
  // optimistically true until the check resolves (see tournament-submenu.ts's
  // own comment on the same tradeoff: this is a UX nicety, the actual gate
  // is enforced server-side either way).
  protected readonly premiumUnlocked = signal(true);
  protected readonly freeMaxTeams = signal(8);
  // Server-sourced (see PremiumFeaturesStatus's own comment) -- the "Plan"
  // card list's real prices, never hardcoded to match the landing page's
  // own marketing copy.
  protected readonly midMaxTeams = signal(48);
  protected readonly midPriceCents = signal(0);
  protected readonly highPriceCents = signal(0);
  // The "Plan" section (see template, below "Paiement de publication")
  // shows this regardless of create/edit mode -- an organization-level
  // concern, not tied to whether this particular tournament exists yet.
  // Full management (subscribe, payment history, receipts) stays on its
  // own dedicated page (admin/organization/subscription); this is just a
  // status summary + a link there, not a re-implementation.
  protected readonly subscriptionStatus = signal<OrganizationSubscriptionStatus | null>(null);
  // Launch offer, same as the subscription page and the mobile wizard: null
  // while loading or for a non-admin (the endpoint is ORG_ADMIN only).
  protected readonly launchPromo = signal<LaunchPromoStatus | null>(null);
  // Welcome offer: one of the organization's first 3 published tournaments,
  // Grand format for free (see the API's welcomeOfferCovers).
  protected readonly welcomeOffer = signal(false);

  // Cards for the Plan section's grid (template, below the payment table) --
  // name/description text stays the landing page's own copy
  // (landing.pricing.*.tag/.desc, same call as team-list.page.ts's
  // tierLabel), but the price is always formatted live from
  // midPriceCents()/highPriceCents() rather than the landing page's static
  // "25 €"/"80 €" strings, so it never drifts from what's actually
  // configured server-side.
  // One-line summaries shown while the payment and plan blocks are folded.
  protected readonly paymentSummary = computed(() => {
    const lang = this.languageService.language();
    const t = (key: string) => this.transloco.translate(key, {}, lang);
    if (this.publicationOrdersLoading()) {
      return '';
    }
    const latest = [...this.publicationOrders()].sort((a, b) =>
      (b.paidAt ?? b.createdAt).localeCompare(a.paidAt ?? a.createdAt),
    )[0];
    if (!latest) {
      return t('admin.tournamentForm.payment.never');
    }
    const status =
      latest.status !== 'PAID'
        ? t('admin.tournamentForm.payment.pending')
        : latest.tierCents > 0
          ? t('admin.tournamentForm.payment.paid')
          : t('admin.tournamentForm.payment.free');
    return [
      this.formatDate(latest.paidAt ?? latest.createdAt),
      this.tierLabelForOrder(latest),
      this.formatAmount(latest.amountCents, latest.currency),
      status,
    ].join(' · ');
  });

  protected readonly planSummary = computed(() => {
    const lang = this.languageService.language();
    const sub = this.subscriptionStatus();
    if (!sub) {
      return '';
    }
    if (sub.status === 'ACTIVE') {
      return this.transloco.translate(
        'admin.tournamentForm.plan.summaryActive',
        { date: this.formatDate(sub.expiresAt) },
        lang,
      );
    }
    if (sub.status === 'PENDING_PAYMENT') {
      return this.transloco.translate('admin.tournamentForm.plan.pending', {}, lang);
    }
    if (!this.isEditMode()) {
      return this.transloco.translate('admin.tournamentForm.plan.summaryPerUse', {}, lang);
    }
    const current = this.planCards().find((card) => card.tier === this.currentTierCode());
    return this.transloco.translate(
      'admin.tournamentForm.plan.summaryCurrent',
      { plan: current?.name ?? '' },
      lang,
    );
  });

  protected readonly planCards = computed(() => {
    const lang = this.languageService.language();
    const t = (key: string) => this.transloco.translate(key, {}, lang);
    return [
      {
        tier: 'FREE' as const,
        name: t('landing.pricing.free.tag'),
        price: t('landing.pricing.free.price'),
        desc: t('landing.pricing.free.desc'),
      },
      {
        tier: 'STANDARD' as const,
        name: t('landing.pricing.standard.tag'),
        price: this.formatAmount(this.midPriceCents(), 'eur'),
        desc: t('landing.pricing.standard.desc'),
      },
      {
        tier: 'LARGE' as const,
        name: t('landing.pricing.large.tag'),
        price: this.formatAmount(this.highPriceCents(), 'eur'),
        desc: t('landing.pricing.large.desc'),
      },
    ];
  });

  private readonly tierOrder: Record<'FREE' | 'STANDARD' | 'LARGE', number> = {
    FREE: 0,
    STANDARD: 1,
    LARGE: 2,
  };

  // Mirrors TournamentsService.tierCodeForFeeCents (apps/api) exactly --
  // the SUM of every PAID order's tierCents is the source of truth for
  // "what's already been paid for" (never the tournament's current team
  // count, which can grow past what was paid for and get blocked
  // separately, see assertTeamAdditionAllowed). A sum, not the largest
  // single order -- each order is itself already a gap/top-up amount
  // (requiredCents - alreadyPaidCents at the time it was charged), so
  // taking just the max under-counts as soon as a tournament crosses a
  // second tier (e.g. FREE->STANDARD->LARGE): the LARGE top-up's own amount
  // can be smaller than the STANDARD order before it. Summed on tierCents,
  // not amountCents: a Stripe coupon can discount the amount actually
  // charged below the tier's sticker price, down to 0 for a 100%-off
  // coupon, but the tier itself was still genuinely unlocked.
  protected readonly currentTierCode = computed<'FREE' | 'STANDARD' | 'LARGE'>(() => {
    // Welcome offer: Grand format from the draft on (it's granted on publish).
    if (this.welcomeOffer()) {
      return 'LARGE';
    }
    const totalPaidTierCents = this.publicationOrders()
      .filter((order) => order.status === 'PAID')
      .reduce((sum, order) => sum + order.tierCents, 0);
    if (totalPaidTierCents <= 0) {
      return 'FREE';
    }
    const highPriceCents = this.highPriceCents();
    return totalPaidTierCents >= highPriceCents && highPriceCents > 0 ? 'LARGE' : 'STANDARD';
  });

  // Per-row mirror of currentTierCode's own threshold logic, for the "Plan"
  // column of the payment-history table -- which tier THIS one order
  // represents, independent of any discount (tierCents, not amountCents).
  protected switchToFullMode(): void {
    void this.authService.setAdminUiMode('FULL');
  }

  protected tierLabelForOrder(order: PublicationOrder): string {
    const lang = this.languageService.language();
    if (order.tierCents <= 0) {
      return this.transloco.translate('landing.pricing.free.tag', {}, lang);
    }
    const highPriceCents = this.highPriceCents();
    const key =
      order.tierCents >= highPriceCents && highPriceCents > 0
        ? 'landing.pricing.large.tag'
        : 'landing.pricing.standard.tag';
    return this.transloco.translate(key, {}, lang);
  }

  // "Réduction" column -- the Stripe coupon applied to this order, if any.
  // At most one of discountPercent/discountAmountCents is ever set (mirrors
  // Stripe's own coupon shape: percent_off XOR amount_off). Null when no
  // coupon was applied.
  protected discountLabelForOrder(order: PublicationOrder): string | null {
    if (order.discountPercent != null) {
      return `-${order.discountPercent}%`;
    }
    if (order.discountAmountCents != null) {
      return `-${this.formatAmount(order.discountAmountCents, order.currency)}`;
    }
    return null;
  }

  // Set when the organizer clicks a higher tier's card -- the confirm popup
  // (template) reads this to show "changer de plan de X à Y ?" before
  // selectTier() itself ever calls the API (confirmTierChangeAction does).
  protected readonly confirmTierChange = signal<{
    tier: 'STANDARD' | 'LARGE';
    fromLabel: string;
    toLabel: string;
  } | null>(null);
  protected readonly tierChanging = signal(false);
  protected readonly tierChangeError = signal<string | null>(null);
  private readonly tierChangeErrorSnackbar = showErrorsInSnackbar(this.tierChangeError);

  protected selectTier(tier: 'FREE' | 'STANDARD' | 'LARGE'): void {
    if (tier === 'FREE' || this.tierOrder[tier] <= this.tierOrder[this.currentTierCode()]) {
      // No card for FREE and no downgrade path -- a paid tier is never
      // lowered client-side, only ever upgraded.
      return;
    }
    const cards = this.planCards();
    const fromLabel = cards.find((card) => card.tier === this.currentTierCode())?.name ?? '';
    const toLabel = cards.find((card) => card.tier === tier)?.name ?? '';
    this.tierChangeError.set(null);
    this.confirmTierChange.set({ tier, fromLabel, toLabel });
  }

  protected cancelTierChange(): void {
    if (this.tierChanging()) {
      return;
    }
    this.confirmTierChange.set(null);
    this.tierChangeError.set(null);
  }

  protected async confirmTierChangeAction(): Promise<void> {
    const change = this.confirmTierChange();
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!change || !organizationId || !tournamentId || this.tierChanging()) {
      return;
    }
    this.tierChanging.set(true);
    this.tierChangeError.set(null);
    try {
      const result = await this.tournamentsService.payForTournamentTier(
        organizationId,
        tournamentId,
        change.tier,
      );
      if (result.status === 'PENDING_PAYMENT') {
        window.location.href = result.checkoutUrl;
        return;
      }
      // Nothing left to pay for (e.g. the organization's annual subscription
      // kicked in mid-flow) -- just refresh so the grid reflects it.
      this.confirmTierChange.set(null);
      void this.loadPremiumFeatures();
      void this.loadPublicationOrders();
    } catch {
      this.tierChangeError.set('admin.tournamentForm.plan.error');
    } finally {
      this.tierChanging.set(false);
    }
  }

  protected statusLabel(status: TournamentStatus): string {
    return this.transloco.translate(STATUS_LABEL_KEYS[status], {}, this.languageService.language());
  }

  protected readonly form = this.formBuilder.nonNullable.group({
    name: ['', Validators.required],
    sportId: ['', Validators.required],
    // Game format, e.g. "8 vs 8" -- required, picked from the sport's list.
    format: ['', Validators.required],
    // <input type="date"> value format (YYYY-MM-DD) -- converted to/from
    // the API's ISO datetime strings in loadTournament()/submit() below.
    startDate: [''],
    endDate: [''],
    isOnline: [false],
    isListed: [true],
    theme: ['INK_SIGNAL' as PublicTheme],
  });

  /**
   * Creation only: what the calendar will need, asked up front so nobody
   * discovers it missing at generation time -- the categories (Senior
   * preselected, at least one), the venue (the tournament's name when left
   * empty) and its number of fields (« Terrain 1 », « Terrain 2 »...).
   */
  protected readonly ageCategories = AGE_CATEGORIES;
  protected readonly setupCategories = signal<string[]>(['Senior']);
  protected readonly setupOtherCategories = signal('');
  protected readonly setupFieldCount = signal('2');
  /**
   * Planned number of teams per category name (empty = not fixed): saved
   * as the category's places (Category.maxTeams), the same number that caps
   * online registrations -- one value, nothing to keep in sync.
   */
  protected readonly setupTeamCounts = signal<Record<string, string>>({});
  protected readonly setupCategoryNames = computed(() => {
    const names = [
      ...this.setupCategories(),
      ...this.setupOtherCategories()
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean),
    ];
    return [...new Set(names)];
  });
  protected readonly setupFieldCountValid = computed(() => {
    const count = Number(this.setupFieldCount());
    return Number.isInteger(count) && count >= 1 && count <= 50;
  });
  protected readonly setupTeamCountsValid = computed(() =>
    this.setupCategoryNames().every((name) => this.setupTeamCount(name) !== undefined),
  );
  protected readonly setupValid = computed(
    () =>
      this.setupCategoryNames().length > 0 &&
      this.setupFieldCountValid() &&
      this.setupTeamCountsValid(),
  );

  /** null = not fixed, undefined = invalid. */
  private setupTeamCount(name: string): number | null | undefined {
    const raw = (this.setupTeamCounts()[name] ?? '').trim();
    if (!raw) {
      return null;
    }
    const count = Number(raw);
    return Number.isInteger(count) && count >= 2 && count <= 256 ? count : undefined;
  }

  protected onSetupTeamCountChange(name: string, value: string): void {
    this.setupTeamCounts.update((counts) => ({ ...counts, [name]: value }));
  }

  protected toggleSetupCategory(name: string): void {
    this.setupCategories.update((names) =>
      names.includes(name) ? names.filter((n) => n !== name) : [...names, name],
    );
  }

  protected readonly newCategoryName = signal('');
  // Predefined categories (U5..U20, Senior, Vétéran) -- same list as the
  // quick event form; the ones the tournament already has are left out.
  protected readonly newCategoryOptions = computed<SelectOption[]>(() => {
    const used = new Set(this.categories().map((category) => category.name));
    return [
      {
        value: '',
        label: this.transloco.translate(
          'admin.tournamentForm.categories.choose',
          {},
          this.languageService.language(),
        ),
      },
      ...AGE_CATEGORIES.filter((name) => !used.has(name)).map((name) => ({
        value: name,
        label: name,
      })),
    ];
  });
  protected readonly newCategoryFeeCents = signal('');
  protected readonly categoryFeeDraftById = signal<Record<string, string>>({});
  protected readonly newDivisionNameByCategory = signal<Record<string, string>>({});
  protected readonly newVenueName = signal('');
  // Full postal address of the suggestion picked for the new venue (saved
  // as Venue.address) -- dropped as soon as the name is retyped by hand.
  private readonly newVenueAddress = signal<string | null>(null);
  protected readonly venueSearch = inject(AddressSearchService).autocomplete(() =>
    this.languageService.language(),
  );
  protected readonly newFieldNameByVenue = signal<Record<string, string>>({});

  // Draft text for the free-text content sections (Description/Règlement/
  // Infos pratiques) -- each saved independently via its own "Enregistrer"
  // button, same pattern as categoryFeeDraftById above, just one field each
  // instead of one per category.
  protected readonly descriptionDraft = signal('');
  protected readonly rulesDraft = signal('');
  protected readonly practicalInfoDraft = signal('');
  protected readonly newSponsorName = signal('');
  protected readonly newSponsorLinkUrl = signal('');

  // Exposed as a field (rather than a constructor-local const) so the
  // "Personnalisation" panel's theme grid can highlight the currently
  // selected card via themeChoices()/currentThemeLabel() above, in addition
  // to the constructor's own use below (applying it live to the admin
  // shell).
  protected readonly selectedTheme = toSignal(this.form.controls.theme.valueChanges, {
    initialValue: this.form.controls.theme.value,
  });

  constructor() {
    this.form.controls.sportId.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe((sportId) => this.selectedSportId.set(sportId));
    this.form.controls.format.valueChanges
      .pipe(takeUntilDestroyed())
      .subscribe((format) => this.formatValue.set(format));
    // No format yet (new tournament, or one created before the list), or a
    // new tournament switching sport: the sport's usual format.
    effect(() => {
      const sportName = this.selectedSportName();
      const format = this.formatValue();
      if (!sportName) {
        return;
      }
      const editing = untracked(() => this.isEditMode());
      if (!format || (!editing && !gameFormatsFor(sportName).includes(format))) {
        this.form.controls.format.setValue(defaultGameFormat(sportName));
      }
    });
    effect(() => {
      this.tournamentId();
      void this.load();
    });
    if (this.route.snapshot.queryParamMap.get('publishCancelled')) {
      this.errorMessage.set('admin.tournamentForm.cancelledPayment');
    }

    // Applies the selected public theme across the whole admin app as soon
    // as it's picked, not just this page -- setAdminTheme persists it
    // (ThemeService.adminTheme), so it survives navigating to this
    // tournament's other sub-pages (Équipes, Arbitres, Structure,
    // Calendrier, Scores, Classement) as well as Tournois/Collaborateurs,
    // and resetThemeGuard restores it (instead of the fixed product
    // identity) the next time /admin is entered from outside.
    effect(() => {
      this.themeService.setAdminTheme(document.documentElement, THEME_MAP[this.selectedTheme()]);
    });
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    this.newCategoryName.set('');
    this.newCategoryFeeCents.set('');
    this.categoryFeeDraftById.set({});
    this.newDivisionNameByCategory.set({});
    this.newVenueName.set('');
    this.newFieldNameByVenue.set({});
    this.newSponsorName.set('');
    this.newSponsorLinkUrl.set('');
    this.publicationOrders.set([]);
    this.publicationOrdersLoading.set(true);
    try {
      this.sports.set(await this.sportsService.listSports());
      if (this.isEditMode()) {
        await this.loadTournament();
      }
      void this.loadPremiumFeatures();
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.loadData');
    } finally {
      this.loading.set(false);
    }
  }

  // A brand-new tournament (create mode, no tournamentId yet) always has 0
  // teams -- checked against the organization's subscription directly
  // instead of the per-tournament endpoint, same reasoning as
  // TournamentsService.create()'s own theme guard on the API side.
  private async loadPremiumFeatures(): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    try {
      const tournamentId = this.tournamentId();
      if (tournamentId) {
        const status = await this.tournamentsService.getPremiumFeatures(
          organizationId,
          tournamentId,
        );
        this.premiumUnlocked.set(status.unlocked);
        this.welcomeOffer.set(status.welcomeOffer ?? false);
        this.freeMaxTeams.set(status.freeMaxTeams);
        this.midMaxTeams.set(status.midMaxTeams);
        this.midPriceCents.set(status.midPriceCents);
        this.highPriceCents.set(status.highPriceCents);
      }
      // Always fetched (not just create mode, unlike the branch above) --
      // the "Plan" section shows it either way. In create mode it's also
      // still what premiumUnlocked falls back to, same as before.
      void this.organizationsService
        .getLaunchPromoStatus(organizationId)
        .then((promo) => this.launchPromo.set(promo))
        .catch(() => this.launchPromo.set(null));
      const subscription = await this.organizationsService.getSubscriptionStatus(organizationId);
      this.subscriptionStatus.set(subscription);
      if (!tournamentId) {
        this.premiumUnlocked.set(subscription.status === 'ACTIVE');
      }
    } catch {
      // Read-only status check -- see tournament-submenu.ts's own comment.
    }
  }

  private async loadTournament(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    const tournament = await this.tournamentsService.getTournament(organizationId, tournamentId);
    this.tournament.set(tournament);
    this.organizerClubId.set(tournament.organizerClubId ?? '');
    this.organizerByClub.set(!!tournament.organizerClubId);
    this.organizerClubLabel.set(tournament.organizerClubName ?? '');
    this.form.patchValue({
      name: tournament.name,
      sportId: tournament.sportId,
      format: tournament.format ?? '',
      // Slice to the date-only part an <input type="date"> expects -- the
      // API always returns a full ISO datetime string (e.g.
      // "2026-06-11T00:00:00.000Z"), which always starts with YYYY-MM-DD.
      startDate: tournament.startDate?.slice(0, 10) ?? '',
      endDate: tournament.endDate?.slice(0, 10) ?? '',
      isOnline: tournament.isOnline,
      isListed: tournament.isListed,
      theme: tournament.theme,
    });
    this.descriptionDraft.set(tournament.description ?? '');
    this.rulesDraft.set(tournament.rules ?? '');
    this.practicalInfoDraft.set(tournament.practicalInfo ?? '');
    this.sponsors.set(await this.sponsorsService.list(organizationId, tournamentId));
    const categories = await this.tournamentsService.listCategories(organizationId, tournamentId);
    this.categories.set(categories);
    this.categoryFeeDraftById.set(
      Object.fromEntries(
        categories.map((category) => [
          category.id,
          category.registrationFeeCents !== null ? String(category.registrationFeeCents / 100) : '',
        ]),
      ),
    );
    this.venues.set(await this.tournamentsService.listVenues(organizationId, tournamentId));
    this.regLevel.set(tournament.level ?? '');
    void this.loadPublicationOrders();
    void this.loadRegistrations();
  }

  private async loadPublicationOrders(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      this.publicationOrdersLoading.set(false);
      return;
    }
    this.publicationOrdersLoading.set(true);
    try {
      this.publicationOrders.set(
        await this.tournamentsService.listPublicationOrders(organizationId, tournamentId),
      );
    } catch {
      // Non-blocking: the tournament itself already loaded above, this
      // table just stays empty on failure.
    } finally {
      this.publicationOrdersLoading.set(false);
    }
  }

  protected async submit(): Promise<void> {
    const organizationId = this.organization()?.id;
    if (
      !organizationId ||
      this.form.invalid ||
      this.submitting() ||
      (!this.isEditMode() && !this.setupValid())
    ) {
      return;
    }
    this.submitting.set(true);
    this.errorMessage.set(null);
    try {
      const { name, sportId, format, startDate, endDate, isOnline, isListed, theme } =
        this.form.getRawValue();
      const tournamentId = this.tournamentId();
      if (this.isEditMode() && tournamentId) {
        const updated = await this.tournamentsService.updateTournament(
          organizationId,
          tournamentId,
          {
            name,
            sportId,
            format,
            // null (not undefined) clears the date server-side -- an empty
            // field means "no date", not "leave the existing one alone".
            startDate: startDate || null,
            endDate: endDate || null,
            isOnline,
            isListed,
            theme,
            organizerClubId: this.organizerClubToSave(),
          },
        );
        this.tournament.set(updated);
      } else {
        const created = await this.tournamentsService.createTournament(organizationId, {
          name,
          sportId,
          format,
          startDate: startDate || undefined,
          endDate: endDate || undefined,
          isOnline,
          isListed,
          theme,
          organizerClubId: this.organizerClubToSave() || undefined,
        });
        try {
          await this.createSetup(organizationId, created.id, name);
        } catch {
          // The tournament exists: its page lists what's missing and the
          // « Avant de continuer » dialog offers to add it.
        }
        // Next step of the setup path: the teams.
        await this.router.navigate(['/admin/tournaments', created.id, 'teams']);
      }
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.save');
    } finally {
      this.submitting.set(false);
    }
  }

  /** Categories, venue and fields asked at creation (see setupCategories). */
  private async createSetup(
    organizationId: string,
    tournamentId: string,
    tournamentName: string,
  ): Promise<void> {
    for (const categoryName of this.setupCategoryNames()) {
      const category = await this.tournamentsService.createCategory(
        organizationId,
        tournamentId,
        categoryName,
      );
      const teamCount = this.setupTeamCount(categoryName);
      if (teamCount) {
        await this.tournamentsService.updateCategoryCapacity(
          organizationId,
          tournamentId,
          category.id,
          teamCount,
        );
      }
    }
    const venue = await this.tournamentsService.createVenue(organizationId, tournamentId, {
      name: this.newVenueName().trim() || tournamentName,
      address: this.newVenueAddress() ?? undefined,
    });
    this.newVenueName.set('');
    this.newVenueAddress.set(null);
    const count = Number(this.setupFieldCount());
    for (let n = 1; n <= count; n++) {
      await this.tournamentsService.createField(organizationId, tournamentId, venue.id, {
        name: this.transloco.translate('admin.prerequisites.fields.fieldName', { n }),
      });
    }
  }

  protected async publish(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    this.errorMessage.set(null);
    try {
      const result = await this.tournamentsService.publish(organizationId, tournamentId);
      if (result.status === 'PENDING_PAYMENT') {
        window.location.href = result.checkoutUrl;
        return;
      }
      this.tournament.set(result);
      void this.loadPublicationOrders();
    } catch (error) {
      this.errorMessage.set(this.publishErrorKey(error));
    }
  }

  // assertReadyToPublish (apps/api) attaches a `code` to its 409 body --
  // each maps to a precise, translated reason instead of the generic
  // "action not allowed" every other 409 on this page still falls back to,
  // since these three are the ones an organizer can actually act on
  // (add a category/structure/calendar) rather than a state conflict to
  // just retry later.
  private publishErrorKey(error: unknown): string {
    if (error instanceof HttpErrorResponse && error.status === 409) {
      const code = (error.error as { code?: unknown } | null)?.code;
      switch (code) {
        case 'PUBLISH_NO_CATEGORY':
          return 'admin.tournamentForm.errors.publishNoCategory';
        case 'PUBLISH_NO_STRUCTURE':
          return 'admin.tournamentForm.errors.publishNoStructure';
        case 'PUBLISH_NO_CALENDAR':
          return 'admin.tournamentForm.errors.publishNoCalendar';
        default:
          return 'admin.tournamentForm.errors.actionNotAllowed';
      }
    }
    return 'admin.tournamentForm.errors.generic';
  }

  /** Publish / unpublish waits for a confirmation in a popup. */
  protected readonly lifecycleConfirm = signal<'publish' | 'unpublish' | null>(null);

  protected confirmLifecycle(action: 'publish' | 'unpublish'): Promise<void> {
    this.lifecycleConfirm.set(null);
    return action === 'publish' ? this.publish() : this.unpublish();
  }

  protected unpublish(): Promise<void> {
    return this.runLifecycleAction((organizationId, tournamentId) =>
      this.tournamentsService.unpublish(organizationId, tournamentId),
    );
  }

  protected archive(): Promise<void> {
    return this.runLifecycleAction((organizationId, tournamentId) =>
      this.tournamentsService.archive(organizationId, tournamentId),
    );
  }

  protected unarchive(): Promise<void> {
    return this.runLifecycleAction((organizationId, tournamentId) =>
      this.tournamentsService.unarchive(organizationId, tournamentId),
    );
  }

  protected async duplicate(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      const clone = await this.tournamentsService.duplicate(organizationId, tournamentId);
      await this.router.navigate(['/admin/tournaments', clone.id]);
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.duplicate');
    }
  }

  protected logoUrl(url: string | null | undefined): string | null {
    return this.assetUrl.resolve(url ?? null);
  }

  protected openPersonalization(): void {
    this.personalizationOpen.set(true);
  }

  protected closePersonalization(): void {
    this.personalizationOpen.set(false);
  }

  protected selectTheme(choice: { value: PublicTheme; locked: boolean }): void {
    if (choice.locked) {
      return;
    }
    this.form.controls.theme.setValue(choice.value);
  }

  protected async onLogoFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-selecting the same file later (e.g. after an error)
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!file || !organizationId || !tournamentId) {
      return;
    }
    try {
      this.tournament.set(
        await this.tournamentsService.uploadLogo(organizationId, tournamentId, file),
      );
    } catch (error) {
      this.errorMessage.set(this.logoUploadErrorKey(error));
    }
  }

  private logoUploadErrorKey(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      if (error.status === 403) {
        return 'admin.tournamentForm.errors.logoPremiumLocked';
      }
      if (error.status === 400) {
        return 'admin.tournamentForm.errors.logoInvalid';
      }
    }
    return 'admin.tournamentForm.errors.logoUpload';
  }

  protected async removeLogo(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      this.tournament.set(await this.tournamentsService.removeLogo(organizationId, tournamentId));
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.logoRemove');
    }
  }

  protected async onHeaderBackgroundFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!file || !organizationId || !tournamentId) {
      return;
    }
    try {
      this.tournament.set(
        await this.tournamentsService.uploadHeaderBackground(organizationId, tournamentId, file),
      );
    } catch (error) {
      this.errorMessage.set(this.imageUploadErrorKey(error));
    }
  }

  protected async selectHeaderBackgroundPreset(preset: HeaderBackgroundPreset): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      this.tournament.set(
        await this.tournamentsService.setHeaderBackgroundPreset(
          organizationId,
          tournamentId,
          preset,
        ),
      );
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.imageUpload');
    }
  }

  protected async removeHeaderBackground(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      this.tournament.set(
        await this.tournamentsService.removeHeaderBackground(organizationId, tournamentId),
      );
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.imageRemove');
    }
  }

  protected async onPosterFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!file || !organizationId || !tournamentId) {
      return;
    }
    try {
      this.tournament.set(
        await this.tournamentsService.uploadPoster(organizationId, tournamentId, file),
      );
    } catch (error) {
      this.errorMessage.set(this.imageUploadErrorKey(error));
    }
  }

  protected async removePoster(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      this.tournament.set(await this.tournamentsService.removePoster(organizationId, tournamentId));
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.imageRemove');
    }
  }

  // Shared by the header-background and poster uploads above -- same error
  // shape as logoUploadErrorKey (403: premium-locked, 400: invalid file),
  // own wording since both allow larger files (4 Mo) than the logo (2 Mo).
  private imageUploadErrorKey(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      if (error.status === 403) {
        return 'admin.tournamentForm.errors.imagePremiumLocked';
      }
      if (error.status === 400) {
        return 'admin.tournamentForm.errors.imageInvalid';
      }
    }
    return 'admin.tournamentForm.errors.imageUpload';
  }

  protected onDescriptionDraftChange(event: Event): void {
    this.descriptionDraft.set((event.target as HTMLTextAreaElement).value);
  }

  protected async saveDescription(): Promise<void> {
    await this.saveContentField('description', this.descriptionDraft());
  }

  protected onRulesDraftChange(event: Event): void {
    this.rulesDraft.set((event.target as HTMLTextAreaElement).value);
  }

  protected async saveRules(): Promise<void> {
    await this.saveContentField('rules', this.rulesDraft());
  }

  protected onPracticalInfoDraftChange(event: Event): void {
    this.practicalInfoDraft.set((event.target as HTMLTextAreaElement).value);
  }

  protected async savePracticalInfo(): Promise<void> {
    await this.saveContentField('practicalInfo', this.practicalInfoDraft());
  }

  private async saveContentField(
    field: 'description' | 'rules' | 'practicalInfo',
    value: string,
  ): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      this.tournament.set(
        await this.tournamentsService.updateTournament(organizationId, tournamentId, {
          [field]: value,
        }),
      );
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.saveSection');
    }
  }

  protected onNewSponsorNameChange(value: string): void {
    this.newSponsorName.set(value);
  }

  protected onNewSponsorLinkUrlChange(value: string): void {
    this.newSponsorLinkUrl.set(value);
  }

  protected async addSponsor(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    const name = this.newSponsorName().trim();
    if (!organizationId || !tournamentId || !name) {
      return;
    }
    try {
      const linkUrl = this.newSponsorLinkUrl().trim();
      const sponsor = await this.sponsorsService.create(organizationId, tournamentId, {
        name,
        linkUrl: linkUrl || undefined,
      });
      this.sponsors.update((sponsors) => [...sponsors, sponsor]);
      this.newSponsorName.set('');
      this.newSponsorLinkUrl.set('');
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.addSponsor');
    }
  }

  protected async removeSponsor(sponsor: Sponsor): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      await this.sponsorsService.remove(organizationId, tournamentId, sponsor.id);
      this.sponsors.update((sponsors) => sponsors.filter((s) => s.id !== sponsor.id));
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.removeSponsor');
    }
  }

  protected async onSponsorLogoFileSelected(sponsor: Sponsor, event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-selecting the same file later (e.g. after an error)
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!file || !organizationId || !tournamentId) {
      return;
    }
    try {
      const updated = await this.sponsorsService.uploadLogo(
        organizationId,
        tournamentId,
        sponsor.id,
        file,
      );
      this.sponsors.update((sponsors) => sponsors.map((s) => (s.id === updated.id ? updated : s)));
    } catch (error) {
      this.errorMessage.set(
        error instanceof HttpErrorResponse && error.status === 400
          ? 'admin.tournamentForm.errors.logoInvalid'
          : 'admin.tournamentForm.errors.logoUpload',
      );
    }
  }

  protected async removeSponsorLogo(sponsor: Sponsor): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      const updated = await this.sponsorsService.removeLogo(
        organizationId,
        tournamentId,
        sponsor.id,
      );
      this.sponsors.update((sponsors) => sponsors.map((s) => (s.id === updated.id ? updated : s)));
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.logoRemove');
    }
  }

  private async runLifecycleAction(
    action: (organizationId: string, tournamentId: string) => Promise<TournamentDetail>,
  ): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    this.errorMessage.set(null);
    try {
      this.tournament.set(await action(organizationId, tournamentId));
    } catch (error) {
      this.errorMessage.set(
        error instanceof HttpErrorResponse && error.status === 409
          ? 'admin.tournamentForm.errors.actionNotAllowed'
          : 'admin.tournamentForm.errors.generic',
      );
    }
  }

  protected onNewCategoryNameChange(value: string): void {
    this.newCategoryName.set(value);
  }

  protected onNewCategoryFeeCentsChange(value: string): void {
    this.newCategoryFeeCents.set(value);
  }

  protected async addCategory(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    const name = this.newCategoryName().trim();
    if (!organizationId || !tournamentId || !name) {
      return;
    }
    const feeCents = this.newCategoryFeeCents().trim();
    try {
      const category = await this.tournamentsService.createCategory(
        organizationId,
        tournamentId,
        name,
        feeCents ? Number(feeCents) : undefined,
      );
      this.categories.update((categories) => [...categories, category]);
      this.categoryFeeDraftById.update((drafts) => ({ ...drafts, [category.id]: feeCents }));
      this.newCategoryName.set('');
      this.newCategoryFeeCents.set('');
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.addCategory');
    }
  }

  /** "Gratuit · 2 divisions" -- what the folded options currently hold. */
  protected categorySummary(category: Category): string {
    const lang = this.languageService.language();
    const t = (key: string, params: Record<string, unknown> = {}) =>
      this.transloco.translate(`admin.tournamentForm.categories.summary.${key}`, params, lang);
    const fee =
      category.registrationFeeCents !== null && category.registrationFeeCents > 0
        ? new Intl.NumberFormat(lang, { style: 'currency', currency: 'EUR' }).format(
            category.registrationFeeCents / 100,
          )
        : t('free');
    const divisions = category.divisions.length;
    const parts = [
      ...(category.maxTeams ? [t('teams', { count: category.maxTeams })] : []),
      fee,
      ...(divisions > 0 ? [t('divisions', { count: divisions })] : []),
    ];
    return parts.join(' · ');
  }

  // Pre-registrations: one switch, and once on every setting (dates,
  // format, level, payment details, fee and places per category). The
  // requests themselves are handled on the Inscriptions page.
  protected readonly regSettings = signal<RegistrationSettings | null>(null);
  protected readonly regOpensAt = signal('');
  protected readonly regClosesAt = signal('');
  protected readonly regPaymentInfo = signal('');
  // Teams one team manager may register (1 unless raised).
  protected readonly regMaxTeams = signal('1');
  protected readonly regLevel = signal('');
  protected readonly regPendingCount = signal(0);
  protected readonly regBusy = signal(false);
  protected readonly regIndividual = computed(
    () => this.regSettings()?.participantType === 'INDIVIDUAL',
  );

  private async loadRegistrations(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      const [settings, registrations] = await Promise.all([
        this.registrationsService.getSettings(organizationId, tournamentId),
        this.registrationsService.listRegistrations(organizationId, tournamentId),
      ]);
      this.applyRegSettings(settings);
      this.regPendingCount.set(registrations.filter((r) => r.status === 'PENDING').length);
    } catch {
      // Section just stays hidden.
    }
  }

  private applyRegSettings(settings: RegistrationSettings): void {
    this.regSettings.set(settings);
    this.regOpensAt.set(settings.opensAt ? settings.opensAt.slice(0, 10) : '');
    this.regClosesAt.set(settings.closesAt ? settings.closesAt.slice(0, 10) : '');
    this.regPaymentInfo.set(settings.paymentInfo ?? '');
    this.regMaxTeams.set(String(settings.maxTeamsPerRegistrant ?? 1));
  }

  protected onRegPaymentInfo(event: Event): void {
    this.regPaymentInfo.set((event.target as HTMLTextAreaElement).value);
  }

  /** Team sport with a club directory: « Uniquement des clubs de l'annuaire » applies. */
  protected readonly clubDirectoryAvailable = computed(
    () => !this.regIndividual() && clubDirectorySport(this.selectedSportName()) !== null,
  );

  protected async toggleClubDirectoryOnly(event: Event): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    const input = event.target as HTMLInputElement;
    this.regBusy.set(true);
    try {
      this.applyRegSettings(
        await this.registrationsService.updateSettings(organizationId, tournamentId, {
          clubDirectoryOnly: input.checked,
        }),
      );
    } catch {
      input.checked = !input.checked;
    } finally {
      this.regBusy.set(false);
    }
  }

  protected async toggleRegistrations(event: Event): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    const input = event.target as HTMLInputElement;
    this.regBusy.set(true);
    try {
      this.applyRegSettings(
        await this.registrationsService.updateSettings(organizationId, tournamentId, {
          open: input.checked,
        }),
      );
    } catch {
      input.checked = !input.checked;
    } finally {
      this.regBusy.set(false);
    }
  }

  protected async saveRegistrations(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId || this.regBusy()) {
      return;
    }
    this.regBusy.set(true);
    try {
      this.applyRegSettings(
        await this.registrationsService.updateSettings(organizationId, tournamentId, {
          opensAt: this.regOpensAt()
            ? new Date(`${this.regOpensAt()}T00:00:00`).toISOString()
            : null,
          closesAt: this.regClosesAt()
            ? new Date(`${this.regClosesAt()}T23:59:59`).toISOString()
            : null,
          paymentInfo: this.regPaymentInfo().trim() || null,
          maxTeamsPerRegistrant: Math.min(
            50,
            Math.max(1, Math.floor(Number(this.regMaxTeams())) || 1),
          ),
        }),
      );
      await this.tournamentsService.updateTournament(organizationId, tournamentId, {
        level: this.regLevel().trim() || null,
      });
      // Only the categories whose fee or places actually changed.
      for (const category of this.categories()) {
        const fee = this.categoryFeeDraftFor(category.id).trim();
        const feeCents = fee ? Math.round(Number(fee.replace(',', '.')) * 100) : null;
        if (feeCents !== category.registrationFeeCents) {
          await this.saveCategoryFee(category);
        }
        const places = this.capacityDraftFor(category).trim();
        const maxTeams = places ? Math.max(1, Math.round(Number(places))) : null;
        if (maxTeams !== (category.maxTeams ?? null)) {
          await this.saveCategoryCapacity(category);
        }
      }
    } catch {
      this.errorMessage.set('admin.registrationList.errors.save');
    } finally {
      this.regBusy.set(false);
    }
  }

  // One price for every category (0 = free), the essentials' field; a
  // different price per category stays possible in the folded options.
  private readonly regFeeDraft = signal<string | null>(null);

  protected regDefaultFee(): string {
    const draft = this.regFeeDraft();
    if (draft !== null) {
      return draft;
    }
    const first = this.categories()[0];
    return (first && this.categoryFeeDraftFor(first.id)) || '0';
  }

  protected onRegDefaultFeeChange(value: string): void {
    this.regFeeDraft.set(value);
    const fee = Number(value.replace(',', '.')) > 0 ? value : '';
    for (const category of this.categories()) {
      this.onCategoryFeeDraftChange(category.id, fee);
    }
  }

  // Places for pre-registrations, per category (empty = unlimited).
  private readonly capacityDrafts = signal<Record<string, string>>({});

  protected capacityDraftFor(category: Category): string {
    return (
      this.capacityDrafts()[category.id] ??
      (category.maxTeams !== null && category.maxTeams !== undefined
        ? String(category.maxTeams)
        : '')
    );
  }

  protected onCapacityDraftChange(categoryId: string, value: string): void {
    this.capacityDrafts.update((drafts) => ({ ...drafts, [categoryId]: value }));
  }

  protected async saveCategoryCapacity(category: Category): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    const draft = this.capacityDraftFor(category).trim();
    try {
      const updated = await this.tournamentsService.updateCategoryCapacity(
        organizationId,
        tournamentId,
        category.id,
        draft ? Math.max(1, Math.round(Number(draft))) : null,
      );
      this.categories.update((categories) =>
        categories.map((c) => (c.id === category.id ? updated : c)),
      );
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.saveCategoryFee');
    }
  }

  protected categoryFeeDraftFor(categoryId: string): string {
    return this.categoryFeeDraftById()[categoryId] ?? '';
  }

  protected onCategoryFeeDraftChange(categoryId: string, value: string): void {
    this.categoryFeeDraftById.update((drafts) => ({ ...drafts, [categoryId]: value }));
  }

  protected async saveCategoryFee(category: Category): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    const draft = this.categoryFeeDraftFor(category.id).trim();
    try {
      const updated = await this.tournamentsService.updateCategoryFee(
        organizationId,
        tournamentId,
        category.id,
        draft ? Math.round(Number(draft.replace(',', '.')) * 100) : null,
      );
      this.categories.update((categories) =>
        categories.map((c) => (c.id === category.id ? updated : c)),
      );
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.saveCategoryFee');
    }
  }

  protected async removeCategory(category: Category): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      await this.tournamentsService.deleteCategory(organizationId, tournamentId, category.id);
      this.categories.update((categories) => categories.filter((c) => c.id !== category.id));
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.removeCategory');
    }
  }

  protected divisionNameFor(categoryId: string): string {
    return this.newDivisionNameByCategory()[categoryId] ?? '';
  }

  protected onNewDivisionNameChange(categoryId: string, value: string): void {
    this.newDivisionNameByCategory.update((names) => ({ ...names, [categoryId]: value }));
  }

  protected async addDivision(category: Category): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    const name = this.divisionNameFor(category.id).trim();
    if (!organizationId || !tournamentId || !name) {
      return;
    }
    try {
      const division = await this.tournamentsService.createDivision(
        organizationId,
        tournamentId,
        category.id,
        name,
      );
      this.categories.update((categories) =>
        categories.map((c) =>
          c.id === category.id ? { ...c, divisions: [...c.divisions, division] } : c,
        ),
      );
      this.newDivisionNameByCategory.update((names) => ({ ...names, [category.id]: '' }));
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.addDivision');
    }
  }

  protected async removeDivision(category: Category, divisionId: string): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      await this.tournamentsService.deleteDivision(organizationId, tournamentId, divisionId);
      this.categories.update((categories) =>
        categories.map((c) =>
          c.id === category.id
            ? { ...c, divisions: c.divisions.filter((d) => d.id !== divisionId) }
            : c,
        ),
      );
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.removeDivision');
    }
  }

  protected onNewVenueNameChange(value: string): void {
    this.newVenueName.set(value);
    this.newVenueAddress.set(null);
    this.venueSearch.query(value);
  }

  protected onVenueSuggestionSelect(index: number): void {
    const suggestion = this.venueSearch.suggestions()[index];
    if (!suggestion) {
      return;
    }
    this.newVenueName.set(suggestion.name);
    this.newVenueAddress.set(suggestion.address);
    this.venueSearch.clear();
  }

  protected async addVenue(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    const name = this.newVenueName().trim();
    if (!organizationId || !tournamentId || !name) {
      return;
    }
    try {
      const venue = await this.tournamentsService.createVenue(organizationId, tournamentId, {
        name,
        address: this.newVenueAddress() ?? undefined,
      });
      this.venues.update((venues) => [...venues, venue]);
      this.newVenueName.set('');
      this.newVenueAddress.set(null);
      this.venueSearch.clear();
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.addVenue');
    }
  }

  protected async removeVenue(venue: Venue): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      await this.tournamentsService.deleteVenue(organizationId, tournamentId, venue.id);
      this.venues.update((venues) => venues.filter((v) => v.id !== venue.id));
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.removeVenue');
    }
  }

  protected fieldNameFor(venueId: string): string {
    return this.newFieldNameByVenue()[venueId] ?? '';
  }

  protected onNewFieldNameChange(venueId: string, value: string): void {
    this.newFieldNameByVenue.update((names) => ({ ...names, [venueId]: value }));
  }

  protected async addField(venue: Venue): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    const name = this.fieldNameFor(venue.id).trim();
    if (!organizationId || !tournamentId || !name) {
      return;
    }
    try {
      const field = await this.tournamentsService.createField(
        organizationId,
        tournamentId,
        venue.id,
        { name },
      );
      this.venues.update((venues) =>
        venues.map((v) => (v.id === venue.id ? { ...v, fields: [...v.fields, field] } : v)),
      );
      this.newFieldNameByVenue.update((names) => ({ ...names, [venue.id]: '' }));
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.addField');
    }
  }

  /** Rename choices for a category: the predefined list, plus its current name if custom. */
  protected editCategoryOptions(currentName: string): SelectOption[] {
    const used = new Set(
      this.categories()
        .map((category) => category.name)
        .filter((name) => name !== currentName),
    );
    const names = (AGE_CATEGORIES as readonly string[]).includes(currentName)
      ? [...AGE_CATEGORIES]
      : [currentName, ...AGE_CATEGORIES];
    return names.filter((name) => !used.has(name)).map((name) => ({ value: name, label: name }));
  }

  protected isEditing(kind: 'category' | 'venue' | 'field', id: string): boolean {
    const editing = this.editing();
    return editing?.kind === kind && editing.id === id;
  }

  protected startEdit(kind: 'category' | 'venue' | 'field', id: string, name: string): void {
    this.editing.set({ kind, id });
    this.editDraft.set(name);
    this.editAddress.set(undefined);
    this.editVenueSearch.clear();
  }

  protected cancelEdit(): void {
    this.editing.set(null);
    this.editVenueSearch.clear();
  }

  protected onEditDraftChange(value: string): void {
    this.editDraft.set(value);
    if (this.editing()?.kind === 'venue') {
      this.editVenueSearch.query(value);
    }
  }

  protected onEditVenueSuggestionSelect(index: number): void {
    const suggestion = this.editVenueSearch.suggestions()[index];
    if (!suggestion) {
      return;
    }
    this.editDraft.set(suggestion.name);
    this.editAddress.set(suggestion.address);
    this.editVenueSearch.clear();
  }

  protected async saveEdit(): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    const editing = this.editing();
    const name = this.editDraft().trim();
    if (!organizationId || !tournamentId || !editing || !name) {
      return;
    }
    try {
      if (editing.kind === 'category') {
        const updated = await this.tournamentsService.updateCategory(
          organizationId,
          tournamentId,
          editing.id,
          name,
        );
        this.categories.update((categories) =>
          categories.map((c) => (c.id === editing.id ? { ...c, name: updated.name } : c)),
        );
      } else if (editing.kind === 'venue') {
        const address = this.editAddress();
        const updated = await this.tournamentsService.updateVenue(
          organizationId,
          tournamentId,
          editing.id,
          { name, ...(address !== undefined && { address }) },
        );
        this.venues.update((venues) =>
          venues.map((v) =>
            v.id === editing.id ? { ...v, name: updated.name, address: updated.address } : v,
          ),
        );
      } else {
        const updated = await this.tournamentsService.updateField(
          organizationId,
          tournamentId,
          editing.id,
          { name },
        );
        this.venues.update((venues) =>
          venues.map((v) => ({
            ...v,
            fields: v.fields.map((f) => (f.id === editing.id ? { ...f, name: updated.name } : f)),
          })),
        );
      }
      this.cancelEdit();
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.rename');
    }
  }

  protected async removeField(venue: Venue, fieldId: string): Promise<void> {
    const organizationId = this.organization()?.id;
    const tournamentId = this.tournamentId();
    if (!organizationId || !tournamentId) {
      return;
    }
    try {
      await this.tournamentsService.deleteField(organizationId, tournamentId, fieldId);
      this.venues.update((venues) =>
        venues.map((v) =>
          v.id === venue.id ? { ...v, fields: v.fields.filter((f) => f.id !== fieldId) } : v,
        ),
      );
    } catch {
      this.errorMessage.set('admin.tournamentForm.errors.removeField');
    }
  }

  /** Renders the print-only receipt block for this order, then opens the browser's print dialog. */
  protected printReceipt(order: PublicationOrder): void {
    this.printingOrder.set(order);
    const reset = () => {
      this.printingOrder.set(null);
      window.removeEventListener('afterprint', reset);
    };
    window.addEventListener('afterprint', reset);
    // Deferred a tick so Angular renders the print-only block before the
    // print dialog captures the page.
    setTimeout(() => window.print(), 0);
  }

  protected formatDate(iso: string | null): string {
    if (!iso) {
      return '-';
    }
    return new Date(iso).toLocaleDateString(this.languageService.language(), {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  }

  protected formatAmount(amountCents: number, currency: string): string {
    return new Intl.NumberFormat(this.languageService.language(), {
      style: 'currency',
      currency: currency.toUpperCase(),
    }).format(amountCents / 100);
  }
}
