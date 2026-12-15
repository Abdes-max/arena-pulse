import { DecimalPipe } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import { AssetUrlService, PublicApiService } from 'api-client';
import { IonButton, IonContent } from '@ionic/angular/standalone';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { Badge, MatchCard, MatchCardTeam, MatchCardVariant } from 'design-system';
import { LanguageService } from 'design-tokens';
import {
  CompetitionPhase,
  PublicTeamDetail,
  Qualification,
  QualificationTierColor,
  qualificationTierColor,
  RoundLabelLang,
  placementMatchLabel,
  roundLabel,
  Standings,
} from 'shared-models';
import { FavoritesService } from '../../core/favorites.service';
import { OfflineCacheService } from '../../core/offline-cache.service';
import { TournamentContextService } from '../../core/tournament-context.service';

@Component({
  selector: 'app-team-detail-page',
  imports: [Badge, DecimalPipe, IonContent, MatchCard, IonButton, TranslocoPipe],
  templateUrl: './team-detail.page.html',
  styleUrl: './team-detail.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TeamDetailPage {
  private readonly route = inject(ActivatedRoute);
  private readonly api = inject(PublicApiService);
  private readonly context = inject(TournamentContextService);
  protected readonly favorites = inject(FavoritesService);
  private readonly router = inject(Router);
  protected readonly cache = inject(OfflineCacheService);
  protected readonly assetUrl = inject(AssetUrlService);
  private readonly transloco = inject(TranslocoService);
  private readonly language = inject(LanguageService).language;

  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly team = signal<PublicTeamDetail | null>(null);
  protected readonly cachedAt = signal<number | null>(null);
  protected readonly groupStandings = signal<Standings | null>(null);
  private readonly qualifications = signal<Qualification[]>([]);
  private readonly phases = signal<CompetitionPhase[]>([]);

  // Same rules as the Classement page: a plain "Qualifié" badge with a
  // single knockout tier, a colored per-tier label once there are several.
  private readonly tierPhases = computed(() =>
    this.phases()
      .filter((phase) => phase.type === 'KNOCKOUT')
      .sort((a, b) => a.position - b.position),
  );
  protected readonly hasSeveralTiers = computed(() => this.tierPhases().length >= 2);

  private readonly isDecided = (match: PublicTeamDetail['matches'][number]) =>
    match.score !== null || match.status === 'FORFEITED';

  protected readonly playedMatches = computed(
    () => this.team()?.matches.filter((match) => this.isDecided(match)) ?? [],
  );
  protected readonly upcomingMatches = computed(
    () => this.team()?.matches.filter((match) => !this.isDecided(match)) ?? [],
  );

  // Same highlight as the home page's "Prochains matchs": every match tied
  // for the earliest kickoff is featured, the rest stay compact.
  protected isFeatured(match: PublicTeamDetail['matches'][number]): boolean {
    const earliest = this.upcomingMatches()[0]?.timeSlot?.startTime;
    return earliest !== undefined && match.timeSlot?.startTime === earliest;
  }

  constructor() {
    void this.load();
    effect(() => {
      if (this.context.lastMatchEvent()) {
        void this.load();
      }
    });
  }

  /**
   * The whole pool's table + qualification badges, same as apps/web's team
   * page. Best effort: offline or on any failure the page falls back to the
   * team's own figures (t.standing) instead of erroring.
   */
  private async loadGroupTable(slug: string, team: PublicTeamDetail): Promise<void> {
    if (!team.groupId) {
      this.groupStandings.set(null);
      return;
    }
    const [standings, qualifications, phases] = await Promise.all([
      this.api.getStandings(slug, team.groupId).catch(() => null),
      this.api.getQualifications(slug, team.groupId).catch(() => []),
      this.api.listPhases(slug, team.categoryId).catch(() => []),
    ]);
    this.groupStandings.set(standings);
    this.qualifications.set(qualifications);
    this.phases.set(phases);
  }

  protected isQualified(teamId: string): boolean {
    return this.qualifications().some((qualification) =>
      qualification.qualifiedTeams.some((team) => team.id === teamId),
    );
  }

  protected qualificationTier(teamId: string): (QualificationTierColor & { label: string }) | null {
    if (!this.hasSeveralTiers()) {
      return null;
    }
    const qualification = this.qualifications().find((qual) =>
      qual.qualifiedTeams.some((team) => team.id === teamId),
    );
    if (!qualification) {
      return null;
    }
    const tiers = this.tierPhases();
    const index = tiers.findIndex((phase) => phase.id === qualification.targetPhaseId);
    return index >= 0
      ? { label: qualification.targetPhaseName, ...qualificationTierColor(index, tiers.length) }
      : null;
  }

  private async load(): Promise<void> {
    const slug = this.context.slug();
    const teamId = this.route.snapshot.paramMap.get('teamId')!;
    const cacheKey = `team:${slug}:${teamId}`;
    this.loading.set(true);
    this.errorMessage.set(null);
    try {
      const team = await this.api.getTeam(slug, teamId);
      this.team.set(team);
      this.cachedAt.set(null);
      this.cache.set(cacheKey, team);
      await this.loadGroupTable(slug, team);
    } catch (error) {
      const cached = this.cache.get<PublicTeamDetail>(cacheKey);
      if (error instanceof HttpErrorResponse && error.status === 404) {
        // A favorite team that no longer exists: forget it, show the list.
        this.favorites.remove(slug, teamId);
        this.favorites.showTeamListOnce();
        void this.router.navigate(['/', slug, 'team'], { replaceUrl: true });
        return;
      }
      if (this.cache.isNetworkFailure(error) && cached) {
        this.team.set(cached.data);
        this.cachedAt.set(cached.cachedAt);
      } else {
        this.errorMessage.set('teamDetail.loadError');
      }
    } finally {
      this.loading.set(false);
    }
  }

  protected retry(): void {
    void this.load();
  }

  /** Back to the team list, without the Équipes tab bouncing back to the favorite team. */
  protected backToTeams(): void {
    this.favorites.showTeamListOnce();
    void this.router.navigate(['/', this.context.slug(), 'team']);
  }

  protected isFavorite(): boolean {
    const team = this.team();
    return team ? this.favorites.isFavorite(this.context.slug(), team.id) : false;
  }

  protected toggleFavorite(): void {
    const team = this.team();
    if (team) {
      this.favorites.toggle(this.context.slug(), team.id, team.name);
    }
  }

  // Mirrors web's team-detail.page.ts variantFor exactly -- used for the
  // "Joués" list only; "À venir" uses isFeatured (featured/compact), same
  // as web.
  protected variantFor(match: PublicTeamDetail['matches'][number]): MatchCardVariant {
    return match.status === 'LIVE' ? 'live' : 'result';
  }

  // Resolves the logo's relative API path into a URL fetchable from
  // wherever this app is actually running -- see AssetUrlService (mobile
  // runs on a different Capacitor origin than the API, unlike web).
  protected teamCardInput(
    team: { name: string; logoUrl: string | null } | null,
    fallbackLabel: string,
  ): MatchCardTeam {
    return team
      ? { name: team.name, logoUrl: this.assetUrl.resolve(team.logoUrl) }
      : { name: fallbackLabel };
  }

  protected formatKickoff(startTime: string): string {
    return new Date(startTime).toLocaleString(this.language(), {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  }

  protected competitionLabel(match: PublicTeamDetail['matches'][number]): string {
    const lang = this.language() as RoundLabelLang;
    if (match.isThirdPlaceMatch) {
      return this.transloco.translate('home.competition.thirdPlace', {}, lang);
    }
    if (match.knockoutBracketId && match.knockoutTotalRounds !== null) {
      if ((match.placementBase ?? 1) > 1) {
        return placementMatchLabel(2 ** match.knockoutTotalRounds, match, lang);
      }
      return roundLabel(match.knockoutTotalRounds - match.round, lang);
    }
    return this.transloco.translate('teamDetail.poolRound', { round: match.round }, lang);
  }
}
