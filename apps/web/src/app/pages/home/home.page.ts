import { RouterLink } from '@angular/router';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  effect,
  inject,
  signal,
  computed,
} from '@angular/core';
import { FillBar, MatchCard, MatchCardTeam } from 'design-system';
import { AssetUrlService, PublicApiService } from 'api-client';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { LanguageService } from 'design-tokens';
import { TournamentContextService } from '../../core/tournament-context.service';
import { PublicPageCache } from '../../core/public-page-cache';
import { Match, PublicTournament, PublicRegistrationInfo, StandingRow } from 'shared-models';
import { AuthService } from '../../admin/core/auth.service';

interface HomeSnapshot {
  upcomingMatches: Match[];
  recentResults: Match[];
  standings: { group: string; rows: StandingRow[] } | null;
  registration: PublicRegistrationInfo | null;
  myTeams: number;
}

@Component({
  selector: 'app-home-page',
  imports: [FillBar, MatchCard, RouterLink, TranslocoPipe],
  templateUrl: './home.page.html',
  styleUrl: './home.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomePage {
  private readonly api = inject(PublicApiService);
  protected readonly context = inject(TournamentContextService);
  private readonly assetUrl = inject(AssetUrlService);
  private readonly languageService = inject(LanguageService);
  private readonly transloco = inject(TranslocoService);
  protected readonly player = inject(AuthService).currentUser;

  protected readonly tournament = this.context.tournament;
  // Venue (moved to the shell header) and categories (same) are no longer
  // this page's own concern -- both now live on TournamentContextService,
  // shared across every tab.
  protected readonly upcomingMatches = signal<Match[]>([]);
  /** The last scored matches, newest first (first category's pool phase). */
  protected readonly recentResults = signal<Match[]>([]);
  /** That pool's table, shown beside the results. */
  protected readonly standings = signal<{ group: string; rows: StandingRow[] } | null>(null);

  private readonly pageCache = inject(PublicPageCache);

  constructor() {
    // Back on this tab: the last visit's blocks at once, refreshed below.
    const cacheKey = `home|${this.context.slug()}`;
    const cached = this.pageCache.get<HomeSnapshot>(cacheKey);
    if (cached) {
      const { value } = cached;
      this.upcomingMatches.set(value.upcomingMatches);
      this.recentResults.set(value.recentResults);
      this.standings.set(value.standings);
      this.registration.set(value.registration);
      this.myTeams.set(value.myTeams);
    }
    inject(DestroyRef).onDestroy(() =>
      this.pageCache.set<HomeSnapshot>(
        cacheKey,
        {
          upcomingMatches: this.upcomingMatches(),
          recentResults: this.recentResults(),
          standings: this.standings(),
          registration: this.registration(),
          myTeams: this.myTeams(),
        },
        this.pendingLoads === 0 && !this.loadFailed,
      ),
    );
    if (!cached?.fresh) void this.load();
    effect(() => {
      if (this.context.lastMatchEvent()) {
        this.pendingLoads++;
        void this.api
          .listUpcomingMatches(this.context.slug(), 3)
          .then((matches) => this.upcomingMatches.set(matches))
          .finally(() => this.pendingLoads--);
      }
    });
  }

  /** Recent results and the first pool's table -- best effort, both optional. */
  private async loadResults(slug: string): Promise<void> {
    try {
      // The shell already has the categories (no second request).
      const [category] =
        this.context.categoryStatus() === 'ready'
          ? this.context.categories()
          : await this.api.listCategories(slug);
      if (!category) {
        return;
      }
      const phases = await this.api.listPhases(slug, category.id);
      const pool = phases.find((p) => p.type === 'GROUP_STAGE' && !p.isSeedPhase);
      if (!pool) {
        return;
      }
      const matches = await this.api.listPhaseMatches(slug, pool.id);
      this.recentResults.set(
        matches
          .filter((m) => m.score && m.homeTeam && m.awayTeam)
          .sort((a, b) => (b.timeSlot?.startTime ?? '').localeCompare(a.timeSlot?.startTime ?? ''))
          .slice(0, 4),
      );
      const group = pool.groups[0];
      if (group) {
        const table = await this.api.getStandings(slug, group.id);
        if (table.rows.some((row) => row.played > 0)) {
          this.standings.set({ group: group.name, rows: table.rows.slice(0, 6) });
        }
      }
    } catch {
      // Nothing more to show then.
    }
  }

  private async load(): Promise<void> {
    const slug = this.context.slug();
    if (!slug) {
      return;
    }
    this.pendingLoads++;
    try {
      await this.loadBlocks(slug);
    } catch (error) {
      // The next visit refetches everything; the error is reported as before.
      this.loadFailed = true;
      throw error;
    } finally {
      this.pendingLoads--;
    }
  }

  /** Requests still running: the cached snapshot may then miss some. */
  private pendingLoads = 0;
  private loadFailed = false;

  private async loadBlocks(slug: string): Promise<void> {
    // Independent blocks: requested together, not one after the other.
    const results = this.loadResults(slug);
    const registration = this.api.getRegistrationInfo(slug).catch(() => null);
    this.upcomingMatches.set(await this.api.listUpcomingMatches(slug, 3));
    // No registration block when it fails.
    this.registration.set(await registration);
    if (this.player()) {
      try {
        const mine = await this.api.listMyRegistrations();
        this.myTeams.set(
          mine.filter(
            (r) =>
              r.tournament.slug === slug && r.status !== 'REJECTED' && r.status !== 'CANCELLED',
          ).length,
        );
      } catch {
        this.myTeams.set(0);
      }
    }
    await results;
  }

  /** Pre-registrations of this tournament (shown while they're open). */
  protected readonly registration = signal<PublicRegistrationInfo | null>(null);
  // Teams the signed-in manager already registered here ("Déjà inscrit").
  protected readonly myTeams = signal(0);
  protected readonly canRegisterMore = computed(
    () => this.myTeams() < (this.registration()?.maxTeamsPerRegistrant ?? 1),
  );

  // Under the title: "Clôture le samedi 12 décembre".
  protected closesOn(closesAt: string | null): string | null {
    return closesAt
      ? new Date(closesAt).toLocaleDateString(this.transloco.getActiveLang(), {
          weekday: 'long',
          day: 'numeric',
          month: 'long',
        })
      : null;
  }

  // From 3 categories the list folds behind a one-line summary.
  protected readonly categoriesOpen = signal(false);
  protected readonly categoriesFoldable = computed(
    () => (this.registration()?.categories.length ?? 0) >= 3,
  );

  // "4 catégories · 12 places libres · 1 complète" -- places only
  // when every category has a limit.
  protected registrationSummary(categories: PublicRegistrationInfo['categories']): string {
    const t = (key: string, params?: Record<string, unknown>) =>
      this.transloco.translate('home.registration.' + key, params);
    const parts = [t('categories', { count: categories.length })];
    const full = categories.filter((c) => c.remaining === 0).length;
    if (full === categories.length) {
      parts.push(t('full'));
      return parts.join(' · ');
    }
    if (categories.every((c) => c.remaining !== null)) {
      const remaining = categories.reduce((sum, c) => sum + (c.remaining ?? 0), 0);
      parts.push(t(remaining === 1 ? 'freeOne' : 'freeMany', { count: remaining }));
    }
    // Full categories take requests on the waiting list: say so folded too.
    if (full > 0) {
      parts.push(t(full === 1 ? 'fullOne' : 'fullMany', { count: full }));
    }
    return parts.join(' · ');
  }

  // "15 € / équipe", "Gratuit": shown on every category so the cost is
  // known before the form.
  protected feeLabel(cents: number | null, currency: string): string {
    if (!cents) return this.transloco.translate('home.registration.free');
    const fee = new Intl.NumberFormat(this.transloco.getActiveLang(), {
      style: 'currency',
      currency,
      minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    }).format(cents / 100);
    return this.transloco.translate('home.registration.perTeam', { fee });
  }

  // Whether the main "aperçu" column (online notice and/or description) has
  // anything to show -- the venue card that used to live here moved to the
  // shell header, so a tournament with a physical venue and no description
  // now has nothing for this column.
  protected hasOverviewMain(t: PublicTournament): boolean {
    return !!t.description || (t.venues.length === 0 && t.isOnline);
  }

  // Whether the poster side column has anything to show -- used both to
  // gate that column and to collapse the section to a single column when
  // only one of the two sides has content (see home.page.scss).
  protected hasPoster(t: PublicTournament): boolean {
    return !!this.logoUrl(t.posterUrl);
  }

  protected formatKickoff(startTime: string): string {
    return new Date(startTime).toLocaleString(this.languageService.language(), {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  }

  // Resolves the logo's relative API path into a URL fetchable from
  // wherever this app is actually running -- see AssetUrlService.
  protected teamCardInput(
    team: { name: string; logoUrl: string | null } | null,
    fallbackLabel: string,
  ): MatchCardTeam {
    return team
      ? { name: team.name, logoUrl: this.assetUrl.resolve(team.logoUrl) }
      : { name: fallbackLabel };
  }

  protected logoUrl(url: string | null): string | null {
    return this.assetUrl.resolve(url);
  }

  // Featured highlight goes to every match tied for the earliest kickoff,
  // not just the first one in the list -- a plateau round routinely starts
  // several matches at the same time on different fields.
  protected isFeatured(match: Match): boolean {
    const earliest = this.upcomingMatches()[0]?.timeSlot?.startTime;
    return earliest !== undefined && match.timeSlot?.startTime === earliest;
  }

  protected competitionLabel(match: Match): string {
    const lang = this.languageService.language();
    if (match.isThirdPlaceMatch) {
      return this.transloco.translate('home.competition.thirdPlace', {}, lang);
    }
    if (match.knockoutBracketId) {
      return this.transloco.translate('home.competition.final', {}, lang);
    }
    return this.transloco.translate('home.competition.round', { round: match.round }, lang);
  }
}
