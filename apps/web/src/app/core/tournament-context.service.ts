import { Injectable, OnDestroy, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { PublicApiService } from 'api-client';
import { TournamentEventStream } from 'realtime-client';
import {
  buildCompetitionScopes,
  Category,
  CompetitionScope,
  PublicTournament,
} from 'shared-models';
import { environment } from '../../environments/environment';
import { RobotsMetaService } from './robots-meta.service';
import {
  parseCompetitionScopeSelection,
  resolveCompetitionScopeSelection,
  toggleCompetitionScopeSelection,
} from './competition-scope-selection';

type CategoryState =
  | { status: 'idle' | 'loading' | 'error' }
  | { status: 'ready'; categories: Category[]; unassignedCategoryIds: Set<string> };

/**
 * Provided per tournament shell so sibling pages under the same :slug share
 * the tournament and its categories. The standalone TV view loads only the
 * tournament here and refreshes its own competition data.
 */
@Injectable()
export class TournamentContextService implements OnDestroy {
  private readonly api = inject(PublicApiService);
  private readonly robotsMeta = inject(RobotsMetaService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly stream = new TournamentEventStream();
  private readonly queryParams = toSignal(this.route.queryParamMap, {
    initialValue: this.route.snapshot.queryParamMap,
  });
  private readonly categoryState = signal<CategoryState>({ status: 'idle' });
  private loadId = 0;

  readonly slug = signal('');
  readonly tournament = signal<PublicTournament | null>(null);
  readonly loading = signal(true);
  readonly categoryStatus = computed(() => this.categoryState().status);
  readonly categories = computed(() => {
    const state = this.categoryState();
    return state.status === 'ready' ? state.categories : [];
  });
  private readonly unassignedCategoryIds = computed(() => {
    const state = this.categoryState();
    return state.status === 'ready' ? state.unassignedCategoryIds : new Set<string>();
  });
  readonly competitionScopes = computed<CompetitionScope[]>(() => {
    return buildCompetitionScopes(
      this.categories(),
      this.tournament()?.divisionsAsSeparateCompetitions ?? false,
      this.unassignedCategoryIds(),
    );
  });
  readonly selectedScopeKeys = computed<string[] | null>(() => {
    if (!this.tournament() || this.categoryStatus() !== 'ready') return null;
    const scopes = this.competitionScopes();
    const params = this.queryParams();
    if (params.has('scopes')) {
      return parseCompetitionScopeSelection(scopes, params.get('scopes'));
    }
    if (params.has('scope')) {
      return [];
    }
    const categoryId = params.get('categoryId');
    if (!categoryId) return [];
    const divisionParam = params.get('divisionId');
    const divisionId = divisionParam === 'none' ? null : divisionParam;
    const scope = scopes.find(
      (item) => item.categoryId === categoryId && item.divisionId === divisionId,
    );
    return scope ? [scope.key] : [];
  });
  readonly selectedScopes = computed<CompetitionScope[] | null>(() => {
    const selectedKeys = this.selectedScopeKeys();
    if (selectedKeys === null) return null;
    const scopes = this.competitionScopes();
    return resolveCompetitionScopeSelection(scopes, selectedKeys);
  });
  // Holds a Transloco *key*, not the translated text -- resolved in the
  // template (`| transloco`) so it stays reactive to a language switch.
  readonly errorMessage = signal<string | null>(null);

  /**
   * Ticks whenever the SSE stream reports a match changed -- a plain trigger,
   * not the match payload itself, so pages just re-run whatever fetch they
   * already have (docs/architecture/realtime-strategy.md).
   */
  readonly lastMatchEvent = this.stream.lastEvent;
  readonly lastMatchBatch = this.stream.lastMatchBatch;

  toggleScope(scope: CompetitionScope): void {
    const scopes = this.competitionScopes();
    if (scopes.length < 2 || !scopes.some(({ key }) => key === scope.key)) return;
    const nextKeys = toggleCompetitionScopeSelection(
      scopes,
      this.selectedScopeKeys() ?? [],
      scope.key,
    );
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams: {
        scopes: nextKeys.length ? nextKeys.join(',') : null,
        scope: null,
        categoryId: null,
        divisionId: null,
      },
      queryParamsHandling: 'merge',
      preserveFragment: true,
    });
  }

  async load(slug: string, { loadCategories = false } = {}): Promise<void> {
    if (this.slug() === slug && this.tournament()) {
      return;
    }
    const loadId = ++this.loadId;
    this.slug.set(slug);
    this.loading.set(true);
    this.tournament.set(null);
    this.categoryState.set({ status: 'idle' });
    this.errorMessage.set(null);
    this.stream.close();
    try {
      const tournament = await this.api.getTournament(slug);
      if (loadId !== this.loadId) {
        return;
      }
      if (loadCategories) {
        await this.loadCategoryList(slug, loadId, tournament.divisionsAsSeparateCompetitions);
        if (loadId !== this.loadId) return;
      }
      this.tournament.set(tournament);
      this.robotsMeta.setNoIndex(false);
      this.stream.connect(`${environment.apiUrl}/public/tournaments/${slug}/events`);
    } catch {
      if (loadId !== this.loadId) {
        return;
      }
      this.tournament.set(null);
      this.errorMessage.set('shell.error.notFound');
      // Unknown or unpublished slug: still a 200 from nginx, so keep it
      // out of Google's index ("Soft 404").
      this.robotsMeta.setNoIndex(true);
    } finally {
      if (loadId === this.loadId) {
        this.loading.set(false);
      }
    }
  }

  retryCategories(): void {
    if (this.categoryStatus() === 'error') {
      void this.loadCategoryList(
        this.slug(),
        this.loadId,
        this.tournament()?.divisionsAsSeparateCompetitions ?? false,
      );
    }
  }

  private async loadCategoryList(
    slug: string,
    loadId: number,
    divisionsSeparated: boolean,
  ): Promise<void> {
    this.categoryState.set({ status: 'loading' });
    try {
      const [categories, teams] = await Promise.all([
        this.api.listCategories(slug),
        divisionsSeparated ? this.api.listTeams(slug).catch(() => []) : Promise.resolve([]),
      ]);
      const unassignedCategoryIds = new Set(
        teams.filter((team) => team.divisionId === null).map((team) => team.categoryId),
      );
      if (this.loadId === loadId) {
        this.categoryState.set({ status: 'ready', categories, unassignedCategoryIds });
      }
    } catch {
      if (this.loadId === loadId) this.categoryState.set({ status: 'error' });
    }
  }

  ngOnDestroy(): void {
    this.loadId++;
    this.stream.close();
    this.robotsMeta.setNoIndex(false);
  }
}
