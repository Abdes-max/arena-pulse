import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TextField } from 'design-system';
import { AssetUrlService, PublicApiService } from 'api-client';
import { TranslocoPipe } from '@jsverse/transloco';
import { FavoritesService } from '../../core/favorites.service';
import { TournamentContextService } from '../../core/tournament-context.service';
import { filterByCompetitionScopes } from '../../core/competition-scope-selection';
import { PublicTeam } from 'shared-models';

interface TeamGroup {
  key: string;
  categoryId: string | null;
  categoryName: string | null;
  divisionName: string | null;
  teams: PublicTeam[];
}

@Component({
  selector: 'app-team-search-page',
  imports: [RouterLink, TextField, TranslocoPipe],
  templateUrl: './team-search.page.html',
  styleUrl: './team-search.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TeamSearchPage {
  private readonly api = inject(PublicApiService);
  private readonly context = inject(TournamentContextService);
  private readonly favorites = inject(FavoritesService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly assetUrl = inject(AssetUrlService);

  protected readonly loadStatus = signal<'loading' | 'ready' | 'error'>('loading');
  private readonly teams = signal<PublicTeam[]>([]);
  protected readonly query = signal('');
  protected readonly separateDivisions = computed(
    () => this.context.tournament()?.divisionsAsSeparateCompetitions ?? false,
  );

  /** « Sans division » only when the category has divisions (same as apps/mobile). */
  protected showsNoDivision(categoryId: string | null | undefined): boolean {
    return (
      this.separateDivisions() &&
      (this.context.categories().find(({ id }) => id === categoryId)?.divisions.length ?? 0) > 0
    );
  }

  private readonly filteredTeams = computed(() => {
    const query = this.query().trim().toLowerCase();
    // Favorites first (alphabetical among themselves), then the rest --
    // same order as apps/mobile's team-search.page.ts.
    const teams = [...this.teams()].sort((a, b) => {
      const aFavorite = this.isFavorite(a);
      const bFavorite = this.isFavorite(b);
      if (aFavorite !== bFavorite) {
        return aFavorite ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
    return query ? teams.filter((team) => team.name.toLowerCase().includes(query)) : teams;
  });

  protected readonly teamGroups = computed<TeamGroup[]>(() => {
    const teams = this.filteredTeams();
    if (teams.length === 0) {
      return [];
    }
    if ((this.context.selectedScopes()?.length ?? 0) === 1) {
      return [{ key: 'selected', categoryId: null, categoryName: null, divisionName: null, teams }];
    }

    const groupsByScope = new Map<string, TeamGroup>();
    for (const team of teams) {
      const key = `${team.categoryId}:${team.divisionId ?? 'none'}`;
      const group = groupsByScope.get(key);
      if (group) {
        group.teams.push(team);
      } else {
        groupsByScope.set(key, {
          key,
          categoryId: team.categoryId,
          categoryName: team.categoryName,
          divisionName: team.divisionName,
          teams: [team],
        });
      }
    }
    return [...groupsByScope.values()].sort(
      (a, b) =>
        (a.categoryName ?? '').localeCompare(b.categoryName ?? '') ||
        (a.divisionName ?? '').localeCompare(b.divisionName ?? ''),
    );
  });

  constructor() {
    // A visitor following a favorite team lands straight on its page; the
    // page's "Toutes les équipes" link sets showTeamListOnce() to stay here.
    const initialSelection = this.context.selectedScopeKeys();
    if (initialSelection !== null) {
      const favorite = this.favorites.favoriteToOpen(this.context.slug());
      if (favorite) {
        void this.router.navigate(['../team', favorite.teamId], {
          relativeTo: this.route,
          replaceUrl: true,
          queryParamsHandling: 'preserve',
        });
        return;
      }
    }

    effect((onCleanup) => {
      const slug = this.context.slug();
      const scopes = this.context.selectedScopes();
      this.loadStatus.set('loading');
      if (scopes === null) return;
      if (this.context.categories().length === 0) {
        this.teams.set([]);
        this.loadStatus.set('ready');
        return;
      }

      let active = true;
      onCleanup(() => {
        active = false;
      });

      const allScopesSelected = scopes.length === this.context.competitionScopes().length;
      const request = allScopesSelected
        ? this.api.listTeams(slug)
        : scopes.length === 1
          ? this.api.listTeams(
              slug,
              scopes[0].categoryId,
              this.separateDivisions() ? scopes[0].divisionId : undefined,
            )
          : Promise.all(
              [...new Set(scopes.map(({ categoryId }) => categoryId))].map((categoryId) =>
                this.api.listTeams(slug, categoryId),
              ),
            ).then((teamsByCategory) => teamsByCategory.flat());
      void request.then(
        (teams) => {
          if (active) {
            this.teams.set(allScopesSelected ? teams : filterByCompetitionScopes(teams, scopes));
            this.loadStatus.set('ready');
          }
        },
        () => {
          if (active) {
            this.loadStatus.set('error');
          }
        },
      );
    });
  }

  protected onQueryChange(query: string): void {
    this.query.set(query);
  }

  protected isFavorite(team: PublicTeam): boolean {
    return this.favorites.isFavorite(this.context.slug(), team.id);
  }

  protected toggleFavorite(team: PublicTeam): void {
    this.favorites.toggle(this.context.slug(), team.id, team.name);
  }
}
