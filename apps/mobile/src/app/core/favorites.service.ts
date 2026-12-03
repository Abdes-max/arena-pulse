import { Injectable, inject, signal } from '@angular/core';
import { NotificationsService } from './notifications.service';

export interface FavoriteTeam {
  tournamentSlug: string;
  teamId: string;
  teamName: string;
}

const STORAGE_KEY = 'arena-pulse:favorite-teams';

/**
 * Local-only (no mobile auth yet, see docs/architecture/mobile-foundation.md)
 * favorites, persisted in localStorage so they survive app restarts.
 * Provided in root: unlike TournamentContextService, favorites must be
 * readable across tournaments (e.g. a future cross-tournament view).
 */
@Injectable({ providedIn: 'root' })
export class FavoritesService {
  private readonly notifications = inject(NotificationsService);
  private readonly favoritesState = signal<FavoriteTeam[]>(this.readFromStorage());

  readonly favorites = this.favoritesState.asReadonly();

  isFavorite(tournamentSlug: string, teamId: string): boolean {
    return this.favoritesState().some(
      (favorite) => favorite.tournamentSlug === tournamentSlug && favorite.teamId === teamId,
    );
  }

  // Set by the team page's "Toutes les équipes" button so the Équipes tab
  // shows the list once instead of jumping back to the favorite team.
  private skipFavoriteRedirect = false;

  showTeamListOnce(): void {
    this.skipFavoriteRedirect = true;
  }

  /** The favorite team to open the Équipes tab on, or null (consumes showTeamListOnce). */
  favoriteToOpen(tournamentSlug: string): FavoriteTeam | null {
    if (this.skipFavoriteRedirect) {
      this.skipFavoriteRedirect = false;
      return null;
    }
    return this.favoritesFor(tournamentSlug)[0] ?? null;
  }

  favoritesFor(tournamentSlug: string): FavoriteTeam[] {
    return this.favoritesState().filter((favorite) => favorite.tournamentSlug === tournamentSlug);
  }

  /** Forgets a favorite whose team no longer exists (deleted or recreated by the organizer). */
  remove(tournamentSlug: string, teamId: string): void {
    if (this.isFavorite(tournamentSlug, teamId)) {
      const team = this.favoritesFor(tournamentSlug).find((favorite) => favorite.teamId === teamId);
      this.toggle(tournamentSlug, teamId, team?.teamName ?? '');
    }
  }

  toggle(tournamentSlug: string, teamId: string, teamName: string): void {
    const current = this.favoritesState();
    const exists = current.some(
      (favorite) => favorite.tournamentSlug === tournamentSlug && favorite.teamId === teamId,
    );
    const next = exists
      ? current.filter(
          (favorite) => !(favorite.tournamentSlug === tournamentSlug && favorite.teamId === teamId),
        )
      : [...current, { tournamentSlug, teamId, teamName }];
    this.favoritesState.set(next);
    this.writeToStorage(next);
    if (!exists) {
      void this.notifications.requestPermission();
    }
  }

  private readFromStorage(): FavoriteTeam[] {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? (JSON.parse(raw) as FavoriteTeam[]) : [];
    } catch {
      return [];
    }
  }

  private writeToStorage(favorites: FavoriteTeam[]): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(favorites));
    } catch {
      // Storage unavailable (private browsing, quota) -- favorites just won't persist across reloads.
    }
  }
}
