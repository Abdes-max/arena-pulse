import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  signal,
} from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AssetUrlService } from 'api-client';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Badge, BadgeStatus, Button, Select, SelectOption, TimingPill } from 'design-system';
import { DEFAULT_THEME, LanguageService, ThemeService } from 'design-tokens';
import { isTournamentPast } from 'shared-models';
import { AuthService } from '../../core/auth.service';
import { Tournament, TournamentStatus } from '../../core/models';
import { TournamentsService } from '../../core/tournaments.service';
import { injectShareTournament } from '../../core/share-tournament';
import { OrganizationDashboard } from './organization-dashboard';
import { SetupGuide } from './setup-guide';
import { QrPosterDialog } from '../../shared/qr-poster-dialog/qr-poster-dialog';
import { showErrorsInSnackbar } from '../../../core/error-snackbar';

const STATUS_TO_BADGE: Record<TournamentStatus, BadgeStatus> = {
  DRAFT: 'draft',
  PUBLISHED: 'published',
  UNPUBLISHED: 'unpublished',
  ARCHIVED: 'archived',
};

// A tournament list grows mostly with things you're done with (past/
// cancelled editions get archived, not deleted) -- defaulting to "Non
// archivé" keeps that clutter out of the default view instead of "Tous",
// which is still one click away for anyone who does want to see everything.
type StatusFilter = TournamentStatus | 'ALL' | 'NOT_ARCHIVED';

// Maps each StatusFilter value to its admin.tournamentList.status.* key --
// reused both for the filter's own option list and (a subset of it) for the
// [label] override passed to ap-badge per row, so a translated label never
// falls back to ap-badge's own hardcoded French default.
const STATUS_LABEL_KEYS: Record<StatusFilter, string> = {
  NOT_ARCHIVED: 'admin.tournamentList.status.notArchived',
  ALL: 'admin.tournamentList.status.all',
  DRAFT: 'admin.tournamentList.status.draft',
  PUBLISHED: 'admin.tournamentList.status.published',
  UNPUBLISHED: 'admin.tournamentList.status.unpublished',
  ARCHIVED: 'admin.tournamentList.status.archived',
};

// "Période" filter, next to the status one: a tournament is past once its
// last day (endDate, else startDate) is before today -- see isTournamentPast.
type TimeFilter = 'ALL' | 'UPCOMING' | 'PAST';

const TIME_LABEL_KEYS: Record<TimeFilter, string> = {
  ALL: 'admin.tournamentList.time.all',
  UPCOMING: 'admin.tournamentList.time.upcoming',
  PAST: 'admin.tournamentList.time.past',
};

import { gameFormatLabel } from 'shared-models';
@Component({
  selector: 'app-tournament-list-page',
  imports: [
    Badge,
    TimingPill,
    Button,
    OrganizationDashboard,
    QrPosterDialog,
    RouterLink,
    Select,
    SetupGuide,
    TranslocoPipe,
  ],
  templateUrl: './tournament-list.page.html',
  styleUrl: './tournament-list.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TournamentListPage {
  private readonly tournamentsService = inject(TournamentsService);
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  private readonly themeService = inject(ThemeService);
  private readonly languageService = inject(LanguageService);
  private readonly transloco = inject(TranslocoService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly assetUrl = inject(AssetUrlService);

  protected readonly organization = computed(() => this.authService.organizations()[0] ?? null);
  protected readonly user = this.authService.currentUser;
  protected readonly statusBadge = STATUS_TO_BADGE;
  protected readonly simpleMode = this.authService.simpleMode;

  protected readonly today = computed(() =>
    new Date().toLocaleDateString(this.languageService.language(), {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }),
  );

  protected readonly tournaments = signal<Tournament[]>([]);
  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);
  // Anomalies show in the red snackbar, not inline (see showErrorsInSnackbar).
  private readonly errorSnackbar = showErrorsInSnackbar(this.errorMessage);

  // Recomputed on language switch -- [options] is a plain input, not
  // template markup, so there's no `| transloco` pipe to bind it through
  // (same reasoning as CollaboratorsPage.roleOptions).
  protected readonly statusOptions = computed<SelectOption[]>(() => {
    const lang = this.languageService.language();
    return (Object.keys(STATUS_LABEL_KEYS) as StatusFilter[]).map((value) => ({
      value,
      label: this.transloco.translate(STATUS_LABEL_KEYS[value], {}, lang),
    }));
  });
  protected readonly selectedStatus = signal<StatusFilter>('NOT_ARCHIVED');
  protected readonly timeOptions = computed<SelectOption[]>(() => {
    const lang = this.languageService.language();
    return (Object.keys(TIME_LABEL_KEYS) as TimeFilter[]).map((value) => ({
      value,
      label: this.transloco.translate(TIME_LABEL_KEYS[value], {}, lang),
    }));
  });
  protected readonly selectedTime = signal<TimeFilter>('ALL');
  protected readonly filteredTournaments = computed(() => {
    const status = this.selectedStatus();
    const time = this.selectedTime();
    const now = new Date();
    return this.tournaments().filter((tournament) => {
      const statusOk =
        status === 'ALL' ||
        (status === 'NOT_ARCHIVED'
          ? tournament.status !== 'ARCHIVED'
          : tournament.status === status);
      const timeOk = time === 'ALL' || isTournamentPast(tournament, now) === (time === 'PAST');
      return statusOk && timeOk;
    });
  });

  // Keep the same featured-tourmanent ordering as the mobile organizer page:
  // upcoming non-archived editions first (published before drafts), or the
  // most recently ended tournaments when there is nothing upcoming.
  protected readonly featuredUpcoming = computed(() =>
    this.tournaments().some((t) => t.status !== 'ARCHIVED' && !isTournamentPast(t)),
  );
  protected readonly featuredList = computed(() => {
    const byDate = (a: Tournament, b: Tournament) =>
      (a.startDate ?? '9999').localeCompare(b.startDate ?? '9999');
    if (!this.featuredUpcoming()) {
      return [...this.tournaments()].sort((a, b) => byDate(b, a));
    }
    const rank = (t: Tournament) => (t.status === 'PUBLISHED' ? 0 : 1);
    return this.tournaments()
      .filter((t) => t.status !== 'ARCHIVED' && !isTournamentPast(t))
      .sort((a, b) => rank(a) - rank(b) || byDate(a, b));
  });
  protected readonly featuredIndex = signal(0);
  protected readonly featured = computed<Tournament | null>(() => {
    const list = this.featuredList();
    return list[Math.min(this.featuredIndex(), list.length - 1)] ?? null;
  });

  protected statusLabel(status: TournamentStatus): string {
    return this.transloco.translate(STATUS_LABEL_KEYS[status], {}, this.languageService.language());
  }

  constructor() {
    void this.load();

    // Not tied to any one tournament, so it stays on the fixed product
    // identity regardless of the last tournament theme picked in the edit
    // form -- restored to that picked theme (ThemeService.adminTheme) on
    // the way out (same pattern as CollaboratorsPage).
    this.themeService.setTheme(document.documentElement, DEFAULT_THEME);
    this.destroyRef.onDestroy(() => {
      this.themeService.setTheme(document.documentElement, this.themeService.adminTheme());
    });
  }

  private async load(): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      this.loading.set(false);
      return;
    }
    this.loading.set(true);
    try {
      const tournaments = await this.tournamentsService.listTournaments(organizationId);
      this.tournaments.set(tournaments);
    } catch {
      this.errorMessage.set('admin.tournamentList.errorLoad');
    } finally {
      this.loading.set(false);
    }
  }

  protected onStatusFilterChange(value: string): void {
    this.selectedStatus.set(value as StatusFilter);
  }

  protected onTimeFilterChange(value: string): void {
    this.selectedTime.set(value as TimeFilter);
  }

  protected stepFeatured(delta: number): void {
    const count = this.featuredList().length;
    if (count > 1) {
      this.featuredIndex.update((index) => (Math.min(index, count - 1) + delta + count) % count);
    }
  }

  protected playsToday(tournament: Tournament): boolean {
    const day = new Date().toISOString().slice(0, 10);
    const start = tournament.startDate?.slice(0, 10);
    const end = (tournament.endDate ?? tournament.startDate)?.slice(0, 10);
    return !!start && !!end && start <= day && day <= end;
  }

  protected shortDate(tournament: Tournament): string {
    return tournament.startDate
      ? new Date(tournament.startDate).toLocaleDateString(this.languageService.language(), {
          day: 'numeric',
          month: 'short',
          timeZone: 'UTC',
        })
      : '–';
  }

  protected openScores(tournament: Tournament): void {
    void this.router.navigate(['/admin/tournaments', tournament.id, 'scores']);
  }

  protected openStructure(tournament: Tournament): void {
    void this.router.navigate(['/admin/tournaments', tournament.id, 'structure']);
  }

  protected openStandings(tournament: Tournament): void {
    void this.router.navigate(['/admin/tournaments', tournament.id, 'standings']);
  }

  protected openRegistrations(tournament: Tournament): void {
    void this.router.navigate(['/admin/tournaments', tournament.id, 'teams'], {
      fragment: 'inscriptions',
    });
  }

  /** Organization admins: creation, duplication and archiving. */
  protected readonly isOrgAdmin = this.authService.isOrgAdmin;

  /** A collaborator only gets the shortcuts of the rights they hold here. */
  protected can(tournament: Tournament, ...keys: string[]): boolean {
    const permissions = tournament.myPermissions;
    return !permissions || keys.some((key) => permissions.includes(key));
  }

  protected goToCreate(): void {
    void this.router.navigateByUrl('/admin/tournaments/new');
  }

  /**
   * "11 nov. 2026 · Stade Marius Réquier" (or a date range) -- small line
   * under each name. Dates are calendar days stored at UTC midnight, so
   * they're formatted in UTC to never shift by a day.
   */
  /** Categories, then format and level, as small chips under the name. */
  protected detailChips(tournament: Tournament): string[] | null {
    const chips = [
      ...(tournament.categoryNames ?? []),
      gameFormatLabel(tournament.format, tournament.sportName, this.languageService.language()),
    ].filter((chip): chip is string => !!chip);
    return chips.length ? chips : null;
  }

  /** Every place taken: the count turns red, as « Complet » on the public cards. */
  protected placesFull(tournament: Tournament): boolean {
    return (
      tournament.maxPlaces !== null &&
      tournament.maxPlaces !== undefined &&
      (tournament.registeredPlaces ?? 0) >= tournament.maxPlaces
    );
  }

  protected metaLine(tournament: Tournament): string | null {
    const format = (iso: string) =>
      new Date(iso).toLocaleDateString(this.languageService.language(), {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      });
    const start = tournament.startDate ? format(tournament.startDate) : null;
    const end = tournament.endDate ? format(tournament.endDate) : null;
    const dates = start && end && end !== start ? `${start} – ${end}` : (start ?? end);
    return [dates, tournament.venueName].filter(Boolean).join(' · ') || null;
  }

  protected goToCreatePlateau(): void {
    void this.router.navigateByUrl('/admin/tournaments/new-plateau');
  }

  protected editTournament(tournament: Tournament): void {
    void this.router.navigate([
      '/admin/tournaments',
      tournament.id,
      ...this.landingTab(tournament),
    ]);
  }

  /**
   * The tournament's settings (Général) are for organization admins: a
   * collaborator lands on the first tab of their rights (scores for a referee).
   */
  private landingTab(tournament: Tournament): string[] {
    if (!tournament.myPermissions) {
      return [];
    }
    if (this.can(tournament, 'MANAGE_SCORES')) {
      return ['scores'];
    }
    if (this.can(tournament, 'MANAGE_PHASES', 'MANAGE_GENERAL')) {
      return ['structure'];
    }
    if (this.can(tournament, 'MANAGE_SCHEDULE')) {
      return ['schedule'];
    }
    if (this.can(tournament, 'MANAGE_PARTICIPANTS')) {
      return ['teams'];
    }
    return ['standings'];
  }

  protected logoUrl(url: string | null): string | null {
    return this.assetUrl.resolve(url);
  }

  protected publicUrl(tournament: Tournament): string {
    return `/${tournament.slug}`;
  }

  // "Partager" menu: public link, slideshow (TV), QR code and export PDF in
  // one button, listing only what this tournament gives access to -- link,
  // slideshow and QR need it published, QR and PDF need premium features.
  protected readonly shareMenuFor = signal<string | null>(null);
  protected readonly qrFor = signal<Tournament | null>(null);

  // Before publishing the organizer can already preview the site and the
  // slideshow (signed in, see the API's getPublicBySlug) and prepare the QR
  // code (same link, it works for everyone once published); only sharing
  // the link waits for the publication.
  protected shareActions(tournament: Tournament): {
    share: boolean;
    link: boolean;
    tv: boolean;
    qr: boolean;
    pdf: boolean;
  } {
    const published = tournament.status === 'PUBLISHED';
    const premium = tournament.premiumUnlocked ?? false;
    return { share: published, link: true, tv: true, qr: premium, pdf: premium };
  }

  protected isPublished(tournament: Tournament): boolean {
    return tournament.status === 'PUBLISHED';
  }

  protected hasShareActions(tournament: Tournament): boolean {
    const actions = this.shareActions(tournament);
    return actions.share || actions.link || actions.tv || actions.qr || actions.pdf;
  }

  protected toggleShareMenu(tournament: Tournament): void {
    this.shareMenuFor.update((id) => (id === tournament.id ? null : tournament.id));
  }

  protected closeShareMenu(): void {
    this.shareMenuFor.set(null);
  }

  private readonly shareTournament = injectShareTournament();

  protected shareLink(tournament: Tournament): void {
    this.closeShareMenu();
    void this.shareTournament(tournament.name, this.publicAbsoluteUrl(tournament));
  }

  protected openQr(tournament: Tournament): void {
    this.closeShareMenu();
    this.qrFor.set(tournament);
  }

  protected closeQr(): void {
    this.qrFor.set(null);
  }

  // A scanned code has no "current page" to resolve a relative path against.
  protected publicAbsoluteUrl(tournament: Tournament): string {
    return `${window.location.origin}/${tournament.slug}`;
  }

  protected async duplicate(tournament: Tournament): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    try {
      await this.tournamentsService.duplicate(organizationId, tournament.id);
      await this.load();
    } catch {
      this.errorMessage.set('admin.tournamentList.errorDuplicate');
    }
  }

  protected async toggleArchive(tournament: Tournament): Promise<void> {
    const organizationId = this.organization()?.id;
    if (!organizationId) {
      return;
    }
    try {
      if (tournament.status === 'ARCHIVED') {
        await this.tournamentsService.unarchive(organizationId, tournament.id);
      } else {
        await this.tournamentsService.archive(organizationId, tournament.id);
      }
      await this.load();
    } catch {
      this.errorMessage.set('admin.tournamentList.errorArchiveToggle');
    }
  }
}
