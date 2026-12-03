import { Injectable, OnDestroy, computed, inject, signal } from '@angular/core';
import { PublicApiService } from 'api-client';
import { TournamentEventStream } from 'realtime-client';
import {
  Category,
  CompetitionScope,
  PublicTournament,
  buildCompetitionScopes,
} from 'shared-models';
import { environment } from '../../environments/environment';
import { OfflineCacheService } from './offline-cache.service';

/**
 * Provided per TournamentShell instance (not root) so each visited tournament
 * gets its own state, but sibling pages under the same :slug share one fetch.
 */
@Injectable()
export class TournamentContextService implements OnDestroy {
  private readonly api = inject(PublicApiService);
  private readonly cache = inject(OfflineCacheService);
  private readonly stream = new TournamentEventStream();

  readonly slug = signal('');
  readonly tournament = signal<PublicTournament | null>(null);
  readonly loading = signal(true);
  readonly errorMessage = signal<string | null>(null);
  /** Set when `tournament` is last-known cached data rather than a fresh fetch -- see OfflineCacheService. */
  readonly cachedAt = signal<number | null>(null);

  /**
   * Ticks whenever the SSE stream reports a match changed -- a plain trigger,
   * not the match payload itself, so pages just re-run whatever fetch they
   * already have (docs/architecture/realtime-strategy.md).
   */
  readonly lastMatchEvent = this.stream.lastEvent;

  /** The tournament's categories, shared by every page (header pills, filters). */
  readonly categories = signal<Category[]>([]);
  private readonly unassignedCategoryIds = signal<ReadonlySet<string>>(new Set());
  /** Categories -- or category + level when levels play apart -- as on the web. */
  readonly competitionScopes = computed<CompetitionScope[]>(() =>
    buildCompetitionScopes(
      this.categories(),
      this.tournament()?.divisionsAsSeparateCompetitions ?? false,
      this.unassignedCategoryIds(),
    ),
  );
  /** Pills picked in the header; none picked = all of them (web behavior). */
  readonly selectedScopeKeys = signal<string[]>([]);
  readonly selectedScopes = computed<CompetitionScope[]>(() => {
    const keys = this.selectedScopeKeys();
    const scopes = this.competitionScopes();
    return keys.length ? scopes.filter((scope) => keys.includes(scope.key)) : scopes;
  });

  toggleScope(scope: CompetitionScope): void {
    const scopes = this.competitionScopes();
    if (scopes.length < 2) return;
    const keys = this.selectedScopeKeys();
    if (keys.length === 0) {
      this.selectedScopeKeys.set([scope.key]);
      return;
    }
    this.selectedScopeKeys.set(
      keys.includes(scope.key) ? keys.filter((key) => key !== scope.key) : [...keys, scope.key],
    );
  }

  isScopeSelected(scope: CompetitionScope): boolean {
    return this.selectedScopeKeys().includes(scope.key);
  }

  /** Filled pill: picked, or nothing picked yet (everything is shown). */
  isScopeShown(scope: CompetitionScope): boolean {
    const keys = this.selectedScopeKeys();
    return keys.length === 0 || keys.includes(scope.key);
  }

  /** « U8 · Niveau 1 » (or « U8 »), as on the web header. */
  scopeLabel(scope: CompetitionScope, noDivision: string): string {
    const category = this.categories().find(({ id }) => id === scope.categoryId);
    if (!category) return '';
    if (!(this.tournament()?.divisionsAsSeparateCompetitions ?? false)) return category.name;
    const division = category.divisions.find(({ id }) => id === scope.divisionId);
    return category.divisions.length
      ? `${category.name} · ${division?.name ?? noDivision}`
      : category.name;
  }

  /** The scope key a phase of `categoryId` belongs to. */
  scopeKeyOf(categoryId: string, divisionId: string | null): string {
    const separated = this.tournament()?.divisionsAsSeparateCompetitions ?? false;
    return `${categoryId}|${separated ? (divisionId ?? 'none') : 'none'}`;
  }

  private async loadCategories(slug: string): Promise<void> {
    try {
      const [categories, teams] = await Promise.all([
        this.api.listCategories(slug),
        this.tournament()?.divisionsAsSeparateCompetitions
          ? this.api.listTeams(slug).catch(() => [])
          : Promise.resolve([]),
      ]);
      if (this.slug() !== slug) return;
      this.unassignedCategoryIds.set(
        new Set(teams.filter((team) => team.divisionId === null).map((team) => team.categoryId)),
      );
      this.categories.set(categories);
    } catch {
      // Offline: no pills, pages keep their own data.
    }
  }

  async load(slug: string): Promise<void> {
    if (this.slug() === slug && this.tournament() && this.cachedAt() === null) {
      return;
    }
    if (this.slug() !== slug) {
      this.selectedScopeKeys.set([]);
      this.categories.set([]);
    }
    this.slug.set(slug);
    this.loading.set(true);
    this.errorMessage.set(null);
    const cacheKey = `tournament:${slug}`;
    try {
      const tournament = await this.api.getTournament(slug);
      this.tournament.set(tournament);
      this.cachedAt.set(null);
      this.cache.set(cacheKey, tournament);
      this.stream.connect(`${environment.apiUrl}/public/tournaments/${slug}/events`);
      await this.loadCategories(slug);
    } catch (error) {
      const cached = this.cache.get<PublicTournament>(cacheKey);
      if (this.cache.isNetworkFailure(error) && cached) {
        this.tournament.set(cached.data);
        this.cachedAt.set(cached.cachedAt);
      } else {
        this.tournament.set(null);
        this.errorMessage.set('shell.error.notFound');
      }
    } finally {
      this.loading.set(false);
    }
  }

  ngOnDestroy(): void {
    this.stream.close();
  }
}
