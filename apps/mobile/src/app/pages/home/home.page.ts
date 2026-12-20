import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { IonContent } from '@ionic/angular/standalone';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { FillBar, MatchCard, MatchCardTeam } from 'design-system';
import { AssetUrlService, PublicApiService } from 'api-client';
import { Match, PublicRegistrationInfo, StandingRow } from 'shared-models';
import { environment } from '../../../environments/environment';
import { OrganizerAuthService } from '../../organizer/core/auth.service';
import { TournamentContextService } from '../../core/tournament-context.service';
import { PublicPageCache } from '../../core/public-page-cache';

interface HomeSnapshot {
  upcomingMatches: Match[];
  recentResults: Match[];
  standings: { group: string; rows: StandingRow[] } | null;
  registration: PublicRegistrationInfo | null;
  myTeams: number;
}

/** Mirrors apps/web's home.page.ts (the "Tournoi" tab's content). */
@Component({
  selector: 'app-home-page',
  imports: [FillBar, IonContent, MatchCard, RouterLink, TranslocoPipe],
  templateUrl: './home.page.html',
  styleUrl: './home.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomePage {
  private readonly api = inject(PublicApiService);
  protected readonly context = inject(TournamentContextService);
  private readonly assetUrl = inject(AssetUrlService);
  private readonly transloco = inject(TranslocoService);

  protected readonly tournament = this.context.tournament;
  protected readonly upcomingMatches = signal<Match[]>([]);
  /** The upcoming matches are known (so an empty list really means none left). */
  protected readonly upcomingLoaded = signal(false);
  /** The last scored matches, newest first (first category's pool phase). */
  protected readonly recentResults = signal<Match[]>([]);
  /** That pool's table, shown below the results. */
  protected readonly standings = signal<{ group: string; rows: StandingRow[] } | null>(null);
  // "Inscriptions ouvertes" block (same as apps/web's home page): pre-register
  // a team, and the manager's space once signed in.
  protected readonly registration = signal<PublicRegistrationInfo | null>(null);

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
      this.transloco.translate('manager.home.' + key, params);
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
  protected readonly player = inject(OrganizerAuthService).currentUser;
  // Teams the signed-in manager already registered here ("Déjà inscrit").
  protected readonly myTeams = signal(0);
  protected readonly canRegisterMore = computed(
    () => this.myTeams() < (this.registration()?.maxTeamsPerRegistrant ?? 1),
  );

  // "15 € / équipe", "Gratuit": shown on every category so the cost is
  // known before the form.
  protected feeLabel(cents: number | null, currency: string): string {
    if (!cents) return this.transloco.translate('manager.home.free');
    const fee = new Intl.NumberFormat(this.transloco.getActiveLang(), {
      style: 'currency',
      currency,
      minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    }).format(cents / 100);
    return this.transloco.translate('manager.home.perTeam', { fee });
  }

  protected registrationUrl(slug: string): string {
    return `${environment.webUrl}/${encodeURIComponent(slug)}/register`;
  }

  private readonly pageCache = inject(PublicPageCache);
  /** Requests still running (or failed): the snapshot left behind is then not fresh. */
  private pendingLoads = 0;
  private loadFailed = false;

  constructor() {
    // Back on this tab: the last visit's blocks at once, refreshed below
    // unless left a few seconds ago with no live event since.
    const cacheKey = `home|${this.context.slug()}`;
    const cached = this.pageCache.get<HomeSnapshot>(cacheKey);
    if (cached) {
      this.upcomingMatches.set(cached.value.upcomingMatches);
      this.upcomingLoaded.set(true);
      this.recentResults.set(cached.value.recentResults ?? []);
      this.standings.set(cached.value.standings ?? null);
      this.registration.set(cached.value.registration);
      this.myTeams.set(cached.value.myTeams);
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
    if (!cached?.fresh) void this.track(this.load());
    // Only events after this page opened: load() already has the earlier ones.
    let lastEvent = this.context.lastMatchEvent();
    effect(() => {
      const event = this.context.lastMatchEvent();
      if (event === lastEvent) return;
      lastEvent = event;
      void this.track(
        this.api
          .listUpcomingMatches(this.context.slug(), 3)
          .then((matches) => this.upcomingMatches.set(matches)),
      );
    });
  }

  private async track(load: Promise<void>): Promise<void> {
    this.pendingLoads++;
    try {
      await load;
    } catch (error) {
      this.loadFailed = true;
      throw error;
    } finally {
      this.pendingLoads--;
    }
  }

  private async load(): Promise<void> {
    const slug = this.context.slug();
    if (!slug) {
      return;
    }
    const side: Promise<unknown>[] = [this.loadResults(slug)];
    side.push(
      this.api
        .getRegistrationInfo(slug)
        .then((info) => this.registration.set(info))
        .catch(() => this.registration.set(null)),
    );
    if (this.player()) {
      side.push(
        this.api
          .listMyRegistrations()
          .then((mine) =>
            this.myTeams.set(
              mine.filter(
                (r) =>
                  r.tournament.slug === slug && r.status !== 'REJECTED' && r.status !== 'CANCELLED',
              ).length,
            ),
          )
          .catch(() => this.myTeams.set(0)),
      );
    }
    this.upcomingMatches.set(await this.api.listUpcomingMatches(slug, 3));
    this.upcomingLoaded.set(true);
    await Promise.all(side);
  }

  /** Recent results and the first pool's table -- best effort, both optional. */
  private async loadResults(slug: string): Promise<void> {
    try {
      const [category] =
        this.context.categories().length > 0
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

  protected formatKickoff(startTime: string): string {
    return new Date(startTime).toLocaleString(this.transloco.getActiveLang(), {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  }

  // Resolves the logo's relative API path into a URL fetchable from
  // wherever this app is actually running -- mobile runs on a different
  // Capacitor origin than the API, unlike web, see AssetUrlService.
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
    if (match.isThirdPlaceMatch) {
      return this.transloco.translate('home.competition.thirdPlace');
    }
    if (match.knockoutBracketId) {
      return this.transloco.translate('home.competition.final');
    }
    return this.transloco.translate('home.competition.round', { round: match.round });
  }
}
