import { Injectable, OnDestroy, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { PublicApiService } from 'api-client';
import { TournamentEventStream } from 'realtime-client';
import { Category, CompetitionScope, PublicTournament } from 'shared-models';
import { environment } from '../../environments/environment';
import { RobotsMetaService } from './robots-meta.service';

type CategoryState =
  { status: 'idle' | 'loading' | 'error' } | { status: 'ready'; categories: Category[] };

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
  readonly competitionScopes = computed<CompetitionScope[]>(() => {
    const separateDivisions = this.tournament()?.divisionsAsSeparateCompetitions;
    return this.categories().flatMap((category) => {
      const divisionIds = separateDivisions
        ? [...category.divisions.map((division) => division.id), null]
        : [null];
      return divisionIds.map((divisionId) => ({
        categoryId: category.id,
        divisionId,
        key: `${category.id}:${divisionId ?? 'none'}`,
      }));
    });
  });
  readonly selectedScope = computed<'all' | CompetitionScope | null>(() => {
    if (!this.tournament() || this.categoryStatus() !== 'ready') return null;
    const scopes = this.competitionScopes();
    if (scopes.length === 1) {
      return scopes[0];
    }
    const params = this.queryParams();
    // An explicit scope=all takes precedence. Unknown scope values use the
    // same fallback as an invalid category/division pair.
    if (params.has('scope')) {
      return 'all';
    }
    const categoryId = params.get('categoryId');
    const divisionParam = params.get('divisionId');
    const divisionId = divisionParam === 'none' ? null : divisionParam;
    return (
      scopes.find((scope) => scope.categoryId === categoryId && scope.divisionId === divisionId) ??
      'all'
    );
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

  selectScope(scope: 'all' | CompetitionScope): void {
    const scopes = this.competitionScopes();
    if (
      scopes.length < 2 ||
      (scope !== 'all' &&
        !scopes.some(
          (option) =>
            option.categoryId === scope.categoryId && option.divisionId === scope.divisionId,
        ))
    ) {
      return;
    }
    const queryParams =
      scope === 'all'
        ? { scope: 'all', categoryId: null, divisionId: null }
        : {
            scope: null,
            categoryId: scope.categoryId,
            divisionId: this.tournament()?.divisionsAsSeparateCompetitions
              ? (scope.divisionId ?? 'none')
              : null,
          };
    void this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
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
        await this.loadCategoryList(slug, loadId);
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
      void this.loadCategoryList(this.slug(), this.loadId);
    }
  }

  private async loadCategoryList(slug: string, loadId: number): Promise<void> {
    this.categoryState.set({ status: 'loading' });
    try {
      const categories = await this.api.listCategories(slug);
      if (this.loadId === loadId) this.categoryState.set({ status: 'ready', categories });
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
