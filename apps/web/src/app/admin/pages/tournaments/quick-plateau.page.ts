import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  linkedSignal,
  signal,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AddressSearchService } from 'api-client';
import { AGE_CATEGORIES, defaultGameFormat, gameFormatsFor } from 'shared-models';
import { AutocompleteField, Button, Select, SelectOption, TextField } from 'design-system';
import { LanguageService } from 'design-tokens';
import { AuthService } from '../../core/auth.service';
import { Sport } from '../../core/models';
import { SportsService } from '../../core/sports.service';
import { RegistrationsService } from '../../core/registrations.service';
import { TournamentsService } from '../../core/tournaments.service';
import { knockoutSizesFor, previewPlateau } from '../../shared/plateau-preview';
import { showErrorsInSnackbar } from '../../../core/error-snackbar';

function toInt(value: string): number {
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function todayIsoDate(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/**
 * « Créer un tournoi » -- the one creation screen (it used to be two: this
 * quick plateau and the tournament form's create mode). Asks what the
 * calendar will need: categories (with their planned number of teams),
 * venue and fields. Then either:
 * - « maintenant » (one category): teams « Équipe 1..N », pools and the
 *   calendar are created at once (POST quick-plateau), then « Vérifier &
 *   publier » to rename the teams;
 * - « plus tard » (or several categories): tournament, categories, venue and
 *   fields only, then the Équipes page and the numbered tabs.
 */
import { gameFormatLabel } from 'shared-models';
@Component({
  selector: 'app-quick-plateau-page',
  imports: [AutocompleteField, Button, Select, TextField, TranslocoPipe],
  templateUrl: './quick-plateau.page.html',
  styleUrl: './quick-plateau.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class QuickPlateauPage {
  private readonly authService = inject(AuthService);
  private readonly sportsService = inject(SportsService);
  private readonly tournamentsService = inject(TournamentsService);
  private readonly registrationsService = inject(RegistrationsService);
  private readonly router = inject(Router);
  private readonly transloco = inject(TranslocoService);
  private readonly languageService = inject(LanguageService);

  protected readonly name = signal('');
  // Categories: predefined chips (Senior preselected) plus free names.
  protected readonly ageCategories = AGE_CATEGORIES;
  protected readonly selectedCategories = signal<string[]>(['Senior']);
  protected readonly otherCategories = signal('');
  protected readonly categoryNames = computed(() => [
    ...new Set([
      ...this.selectedCategories(),
      ...this.otherCategories()
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean),
    ]),
  ]);
  /** The one category the format's defaults follow (U11 football -> 8 vs 8). */
  protected readonly categoryName = computed(() => this.categoryNames()[0] ?? '');
  // Planned number of teams per category (« ensuite »), saved as its places
  // (Category.maxTeams) -- the online registrations' limit too.
  protected readonly plannedCounts = signal<Record<string, string>>({});
  protected readonly endDate = signal('');
  protected readonly isOnline = signal(false);
  protected readonly isListed = signal(true);
  // « Maintenant »: teams, pools and calendar at once -- one category only.
  protected readonly generateNow = signal(true);
  /** Online sign-up from the start: the teams come from the registrations. */
  protected readonly openRegistrations = signal(false);
  /** One price per team for every category, in euros (0 = free). */
  protected readonly registrationFee = signal('0');
  protected readonly registrationFeeCents = computed(() => {
    const value = Number(this.registrationFee().replace(',', '.') || '0');
    return Number.isFinite(value) && value >= 0 ? Math.round(value * 100) : null;
  });
  // Placeholder teams « Équipe 1, 2… » only make sense with one category and
  // no sign-up (registered teams would come on top of them).
  protected readonly canGenerate = computed(
    () => this.categoryNames().length === 1 && !this.openRegistrations(),
  );
  protected readonly generating = computed(() => this.generateNow() && this.canGenerate());
  protected readonly sportId = signal('');
  protected readonly date = signal(todayIsoDate());
  protected readonly startTime = signal('10:00');
  protected readonly teamCount = signal('6');
  protected readonly fieldCount = signal('2');
  protected readonly poolCount = signal('1');
  protected readonly matchDurationMinutes = signal('15');
  protected readonly breakDurationMinutes = signal('5');
  // Pause between the pools and the phase finale (shown only with a phase finale).
  protected readonly breakBetweenPhasesMinutes = signal('15');
  // Phase finale: '' = none, else the bracket size (2 = final, 4 = semis...).
  protected readonly knockoutSize = signal('');
  protected readonly thirdPlaceMatch = signal(false);
  protected readonly venueName = signal('');
  private readonly venueAddress = signal<string | null>(null);
  protected readonly venueSearch = inject(AddressSearchService).autocomplete(() =>
    this.languageService.language(),
  );

  /** Bracket sizes the current pools can feed -- the "Phase finale" choices. */
  private readonly knockoutSizes = computed(() =>
    knockoutSizesFor(toInt(this.teamCount()), toInt(this.poolCount())),
  );
  protected readonly knockoutOptions = computed<SelectOption[]>(() => {
    const lang = this.languageService.language();
    const t = (key: string) =>
      this.transloco.translate(`admin.quickPlateau.knockout.${key}`, {}, lang);
    return [
      { value: '', label: t('none') },
      ...this.knockoutSizes().map((size) => ({ value: String(size), label: t(String(size)) })),
    ];
  });
  /** The chosen size, or null if none / no longer possible with the current pools. */
  private readonly effectiveKnockoutSize = computed(() => {
    const size = toInt(this.knockoutSize());
    return this.knockoutSizes().includes(size) ? size : null;
  });

  protected readonly submitting = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  // Anomalies show in the red snackbar, not inline (see showErrorsInSnackbar).
  private readonly errorSnackbar = showErrorsInSnackbar(this.errorMessage);

  private readonly sports = signal<Sport[]>([]);
  protected readonly sportOptions = computed<SelectOption[]>(() =>
    this.sports().map((sport) => ({ value: sport.id, label: sport.name })),
  );
  private readonly sportName = computed(
    () => this.sports().find((sport) => sport.id === this.sportId())?.name ?? '',
  );
  // Game format, required: the sport's list, preselected for the category
  // (e.g. U11 football -> 8 vs 8) until the organizer picks another one.
  protected readonly formatOptions = computed<SelectOption[]>(() =>
    gameFormatsFor(this.sportName()).map((format) => ({
      value: format,
      label: gameFormatLabel(format, this.sportName(), this.languageService.language()),
    })),
  );
  protected readonly format = linkedSignal(() =>
    defaultGameFormat(this.sportName(), this.categoryName()),
  );

  protected readonly preview = computed(() =>
    previewPlateau({
      teamCount: toInt(this.teamCount()),
      fieldCount: toInt(this.fieldCount()),
      poolCount: toInt(this.poolCount()),
      matchDurationMinutes: toInt(this.matchDurationMinutes()),
      breakDurationMinutes: toInt(this.breakDurationMinutes()),
      breakBetweenPhasesMinutes: toInt(this.breakBetweenPhasesMinutes()),
      knockoutSize: this.effectiveKnockoutSize(),
      thirdPlaceMatch: this.thirdPlaceMatch(),
    }),
  );

  /** Wall-clock end of the plateau, e.g. "12:37". */
  protected readonly endTime = computed(() => {
    const preview = this.preview();
    const [hours, minutes] = this.startTime().split(':').map(Number);
    if (!preview || Number.isNaN(hours) || Number.isNaN(minutes)) {
      return null;
    }
    const total = hours * 60 + minutes + preview.durationMinutes;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(Math.floor(total / 60) % 24)}:${pad(total % 60)}`;
  });

  /** null = not fixed, undefined = invalid. */
  protected plannedCount(name: string): number | null | undefined {
    const raw = (this.plannedCounts()[name] ?? '').trim();
    if (!raw) {
      return null;
    }
    const count = Number(raw);
    return Number.isInteger(count) && count >= 2 && count <= 256 ? count : undefined;
  }

  protected readonly plannedCountsValid = computed(() =>
    this.categoryNames().every((name) => this.plannedCount(name) !== undefined),
  );
  /** 20 at most when generating (quick plateau), 50 otherwise. */
  protected readonly fieldCountValid = computed(() => {
    const count = Number(this.fieldCount());
    return Number.isInteger(count) && count >= 1 && count <= (this.generating() ? 20 : 50);
  });

  protected readonly canSubmit = computed(
    () =>
      this.name().trim().length > 0 &&
      this.sportId() !== '' &&
      this.format() !== '' &&
      this.date() !== '' &&
      this.categoryNames().length > 0 &&
      this.fieldCountValid() &&
      (this.generating()
        ? this.startTime() !== '' &&
          this.preview() !== null &&
          toInt(this.matchDurationMinutes()) >= 1
        : this.plannedCountsValid()) &&
      (!this.openRegistrations() || this.registrationFeeCents() !== null) &&
      !this.submitting(),
  );

  protected toggleCategory(name: string): void {
    this.selectedCategories.update((names) =>
      names.includes(name) ? names.filter((n) => n !== name) : [...names, name],
    );
  }

  protected onPlannedCountChange(name: string, value: string): void {
    this.plannedCounts.update((counts) => ({ ...counts, [name]: value }));
  }

  constructor() {
    void this.loadSports();
  }

  private async loadSports(): Promise<void> {
    try {
      const sports = await this.sportsService.listSports();
      this.sports.set(sports);
      // Plateaux are overwhelmingly youth football -- preselect it when present.
      const football = sports.find((sport) => /foot/i.test(sport.name)) ?? sports[0];
      if (football && !this.sportId()) {
        this.sportId.set(football.id);
      }
    } catch {
      this.errorMessage.set('admin.quickPlateau.errors.loadSports');
    }
  }

  /** Pools followed by a phase finale: two phases, so a pause between them. */
  protected hasTwoPhases(): boolean {
    return this.effectiveKnockoutSize() !== null;
  }

  protected hasThirdPlaceOption(): boolean {
    return (this.effectiveKnockoutSize() ?? 0) >= 4;
  }

  protected toggleThirdPlace(event: Event): void {
    this.thirdPlaceMatch.set((event.target as HTMLInputElement).checked);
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

  protected async submit(): Promise<void> {
    const organizationId = this.authService.organizations()[0]?.id;
    if (!organizationId || !this.canSubmit()) {
      return;
    }
    this.errorMessage.set(null);
    this.submitting.set(true);
    try {
      if (this.generating()) {
        await this.createWithCalendar(organizationId);
      } else {
        await this.createToPrepare(organizationId);
      }
    } catch (error) {
      this.errorMessage.set(
        error instanceof HttpErrorResponse && error.status === 400
          ? 'admin.quickPlateau.errors.invalid'
          : 'admin.quickPlateau.errors.generic',
      );
    } finally {
      this.submitting.set(false);
    }
  }

  private venueNameOr(fallback: string): string {
    return this.venueName().trim() || (this.isOnline() ? 'En ligne' : fallback);
  }

  /** « Maintenant »: everything at once, then « Vérifier & publier ». */
  private async createWithCalendar(organizationId: string): Promise<void> {
    const poolCount = toInt(this.poolCount());
    const tournament = await this.tournamentsService.createQuickPlateau(organizationId, {
      name: this.name().trim(),
      sportId: this.sportId(),
      date: this.date(),
      // Built from local date + time so the kickoff is in the organizer's timezone.
      startDateTime: new Date(`${this.date()}T${this.startTime()}`).toISOString(),
      teamCount: toInt(this.teamCount()),
      fieldCount: toInt(this.fieldCount()),
      poolCount,
      matchDurationMinutes: toInt(this.matchDurationMinutes()),
      breakDurationMinutes: toInt(this.breakDurationMinutes()),
      ...(this.effectiveKnockoutSize() && {
        breakBetweenPhasesMinutes: toInt(this.breakBetweenPhasesMinutes()),
        knockoutSize: this.effectiveKnockoutSize()!,
        thirdPlaceMatch: this.hasThirdPlaceOption() && this.thirdPlaceMatch(),
      }),
      ...((this.venueName().trim() || this.isOnline()) && {
        venueName: this.venueNameOr(''),
      }),
      ...(this.venueAddress() && !this.isOnline() && { venueAddress: this.venueAddress()! }),
      categoryName: this.categoryName(),
      format: this.format(),
    });
    // What the quick plateau doesn't take: an end date, online, unlisted.
    const endDate = this.endDate() && this.endDate() !== this.date() ? this.endDate() : null;
    if (endDate || this.isOnline() || !this.isListed()) {
      await this.tournamentsService.updateTournament(organizationId, tournament.id, {
        ...(endDate && { endDate }),
        isOnline: this.isOnline(),
        isListed: this.isListed(),
      });
    }
    await this.router.navigate(['/admin/tournaments', tournament.id, 'review']);
  }

  /** « Plus tard »: tournament, categories (planned teams), venue and fields, then Équipes. */
  private async createToPrepare(organizationId: string): Promise<void> {
    const name = this.name().trim();
    const created = await this.tournamentsService.createTournament(organizationId, {
      name,
      sportId: this.sportId(),
      format: this.format(),
      startDate: this.date(),
      endDate: this.endDate() || undefined,
      isOnline: this.isOnline(),
      isListed: this.isListed(),
    });
    try {
      for (const categoryName of this.categoryNames()) {
        const feeCents = this.openRegistrations() ? this.registrationFeeCents() : null;
        const category = await this.tournamentsService.createCategory(
          organizationId,
          created.id,
          categoryName,
          feeCents ? feeCents : undefined,
        );
        const planned = this.plannedCount(categoryName);
        if (planned) {
          await this.tournamentsService.updateCategoryCapacity(
            organizationId,
            created.id,
            category.id,
            planned,
          );
        }
      }
      const venue = await this.tournamentsService.createVenue(organizationId, created.id, {
        name: this.venueNameOr(name),
        ...(this.venueAddress() && !this.isOnline() && { address: this.venueAddress()! }),
      });
      for (let n = 1; n <= toInt(this.fieldCount()); n++) {
        await this.tournamentsService.createField(organizationId, created.id, venue.id, {
          name: this.transloco.translate('admin.prerequisites.fields.fieldName', { n }),
        });
      }
      if (this.openRegistrations()) {
        await this.registrationsService.updateSettings(organizationId, created.id, { open: true });
      }
    } catch {
      // The tournament exists: « Avant de continuer » offers what's missing.
    }
    await this.router.navigate(['/admin/tournaments', created.id, 'teams']);
  }
}
