import { HeaderBackgroundPreset } from 'shared-models';
import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import {
  Category,
  Division,
  Field,
  PublicationOrder,
  PublicTheme,
  Tournament,
  TournamentAdministrator,
  TournamentDetail,
  TournamentStatus,
  Venue,
} from './models';

export interface CreateTournamentPayload {
  name: string;
  sportId: string;
  startDate?: string;
  endDate?: string;
  isOnline?: boolean;
  isListed?: boolean;
  theme?: PublicTheme;
  // Organizing club (club directory) -- its crest becomes the tournament logo.
  organizerClubId?: string;
  /** Game format, e.g. "8 vs 8" (see gameFormatsFor). */
  format?: string;
}

export interface CreateQuickPlateauPayload {
  name: string;
  sportId: string;
  /** YYYY-MM-DD */
  date: string;
  /** Absolute ISO instant of the first kickoff. */
  startDateTime: string;
  teamCount: number;
  fieldCount: number;
  matchDurationMinutes: number;
  breakDurationMinutes: number;
  /** Pause between the pools and the phase finale (only with a phase finale). */
  breakBetweenPhasesMinutes?: number;
  poolCount?: number;
  withFinal?: boolean;
  /** Phase finale: teams in the knockout bracket (2 = final, 4 = semis...). */
  knockoutSize?: number;
  thirdPlaceMatch?: boolean;
  categoryName?: string;
  format?: string;
  venueName?: string;
  venueAddress?: string;
}

export interface UpdateTournamentPayload {
  name?: string;
  format?: string | null;
  level?: string | null;
  sportId?: string;
  startDate?: string | null;
  endDate?: string | null;
  isOnline?: boolean;
  teamsCanReferee?: boolean;
  divisionsAsSeparateCompetitions?: boolean;
  isListed?: boolean;
  theme?: PublicTheme;
  // '' unlinks the organizing club.
  organizerClubId?: string;
  description?: string;
  rules?: string;
  practicalInfo?: string;
}

// Publishing may require a Stripe payment first (feat/039, tarif calculé sur
// le nombre de catégories/équipes) -- see
// docs/architecture/adr/0006-paid-tournament-publication.md. The tournament
// only actually reaches PUBLISHED once the webhook confirms the payment.
export interface PublishPendingPayment {
  status: 'PENDING_PAYMENT';
  checkoutUrl: string;
}

export type PublishTournamentResult = TournamentDetail | PublishPendingPayment;

// See TournamentsService.payForTeamAdditionTier (apps/api): pays for the
// tier a *prospective* team count would need, without creating the team(s)
// -- unlike PublishTournamentResult, "already covered" here is a plain
// { status: 'PUBLISHED' } rather than the full TournamentDetail, since the
// tournament's own record didn't change.
export type PayForTeamAdditionResult = { status: 'PUBLISHED' } | PublishPendingPayment;

// Logos (tournoi/équipe), thème personnalisé, QR code et export PDF sont
// réservés aux tournois passé le palier gratuit de publication -- voir
// TournamentsService.hasPremiumFeatures (apps/api). `freeMaxTeams` est
// renvoyé par l'API plutôt que dupliqué ici, pour que le message affiché
// reste toujours cohérent avec la valeur réellement configurée côté serveur
// (TOURNAMENT_PUBLICATION_TIER_FREE_MAX_TEAMS).
export interface PremiumFeaturesStatus {
  unlocked: boolean;
  // One of the organization's first 3 published tournaments (or a draft
  // that will be, a slot being left): Grand format for free.
  welcomeOffer?: boolean;
  freeMaxTeams: number;
  // Same reasoning as freeMaxTeams above -- server-sourced so the "Plan"
  // section's card list (tournament-form.page.ts) never hardcodes a price
  // that could drift from what's actually configured.
  midMaxTeams: number;
  midPriceCents: number;
  highPriceCents: number;
}

@Injectable({ providedIn: 'root' })
export class TournamentsService {
  private readonly http = inject(HttpClient);

  private base(organizationId: string): string {
    return `${environment.apiUrl}/organizations/${organizationId}/tournaments`;
  }

  listTournaments(organizationId: string, status?: TournamentStatus): Promise<Tournament[]> {
    const url = status
      ? `${this.base(organizationId)}?status=${status}`
      : this.base(organizationId);
    return firstValueFrom(this.http.get<Tournament[]>(url));
  }

  getTournament(organizationId: string, tournamentId: string): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.get<TournamentDetail>(`${this.base(organizationId)}/${tournamentId}`),
    );
  }

  createTournament(
    organizationId: string,
    payload: CreateTournamentPayload,
  ): Promise<TournamentDetail> {
    return firstValueFrom(this.http.post<TournamentDetail>(this.base(organizationId), payload));
  }

  /** One-call plateau: tournament, placeholder teams, fields, pools and calendar (see QuickPlateauService). */
  createQuickPlateau(
    organizationId: string,
    payload: CreateQuickPlateauPayload,
  ): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.post<TournamentDetail>(`${this.base(organizationId)}/quick-plateau`, payload),
    );
  }

  updateTournament(
    organizationId: string,
    tournamentId: string,
    payload: UpdateTournamentPayload,
  ): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.patch<TournamentDetail>(`${this.base(organizationId)}/${tournamentId}`, payload),
    );
  }

  uploadLogo(organizationId: string, tournamentId: string, file: File): Promise<TournamentDetail> {
    const formData = new FormData();
    formData.append('logo', file);
    return firstValueFrom(
      this.http.post<TournamentDetail>(
        `${this.base(organizationId)}/${tournamentId}/logo`,
        formData,
      ),
    );
  }

  removeLogo(organizationId: string, tournamentId: string): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.delete<TournamentDetail>(`${this.base(organizationId)}/${tournamentId}/logo`),
    );
  }

  uploadHeaderBackground(
    organizationId: string,
    tournamentId: string,
    file: File,
  ): Promise<TournamentDetail> {
    const formData = new FormData();
    formData.append('headerBackground', file);
    return firstValueFrom(
      this.http.post<TournamentDetail>(
        `${this.base(organizationId)}/${tournamentId}/header-background`,
        formData,
      ),
    );
  }

  setHeaderBackgroundPreset(
    organizationId: string,
    tournamentId: string,
    preset: HeaderBackgroundPreset,
  ): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.put<TournamentDetail>(
        `${this.base(organizationId)}/${tournamentId}/header-background/preset`,
        { preset },
      ),
    );
  }

  removeHeaderBackground(organizationId: string, tournamentId: string): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.delete<TournamentDetail>(
        `${this.base(organizationId)}/${tournamentId}/header-background`,
      ),
    );
  }

  uploadPoster(
    organizationId: string,
    tournamentId: string,
    file: File,
  ): Promise<TournamentDetail> {
    const formData = new FormData();
    formData.append('poster', file);
    return firstValueFrom(
      this.http.post<TournamentDetail>(
        `${this.base(organizationId)}/${tournamentId}/poster`,
        formData,
      ),
    );
  }

  removePoster(organizationId: string, tournamentId: string): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.delete<TournamentDetail>(`${this.base(organizationId)}/${tournamentId}/poster`),
    );
  }

  getPremiumFeatures(organizationId: string, tournamentId: string): Promise<PremiumFeaturesStatus> {
    return firstValueFrom(
      this.http.get<PremiumFeaturesStatus>(
        `${this.base(organizationId)}/${tournamentId}/premium-features`,
      ),
    );
  }

  publish(organizationId: string, tournamentId: string): Promise<PublishTournamentResult> {
    return firstValueFrom(
      this.http.post<PublishTournamentResult>(
        `${this.base(organizationId)}/${tournamentId}/publish`,
        {},
      ),
    );
  }

  /** For team-list.page.ts's "you're blocked, upgrade to unblock" dialog -- see the API method's own doc comment for why plain publish() can't be reused here (it prices against the tournament's current, not prospective, team count). */
  payForTeamAdditionTier(
    organizationId: string,
    tournamentId: string,
    additionalTeams: number,
  ): Promise<PayForTeamAdditionResult> {
    return firstValueFrom(
      this.http.post<PayForTeamAdditionResult>(
        `${this.base(organizationId)}/${tournamentId}/publish/upgrade`,
        { additionalTeams },
      ),
    );
  }

  /** For the "Plan" section's card list (tournament-form.page.ts) -- directly pays for a chosen tier, not derived from team count like payForTeamAdditionTier above. */
  payForTournamentTier(
    organizationId: string,
    tournamentId: string,
    tier: 'STANDARD' | 'LARGE',
  ): Promise<PayForTeamAdditionResult> {
    return firstValueFrom(
      this.http.post<PayForTeamAdditionResult>(
        `${this.base(organizationId)}/${tournamentId}/plan`,
        { tier },
      ),
    );
  }

  /**
   * Called from the "publish success" page (session_id is already on its
   * URL, since Stripe appends it to the checkoutUrl's successUrl) --
   * verifies the payment directly against Stripe instead of only ever
   * polling the tournament and hoping the webhook already landed. Always
   * returns the tournament's current state, PUBLISHED or not -- never an
   * error, safe to call unconditionally.
   */
  confirmPublicationPayment(
    organizationId: string,
    tournamentId: string,
    sessionId: string,
  ): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.post<TournamentDetail>(
        `${this.base(organizationId)}/${tournamentId}/publish/confirm`,
        { sessionId },
      ),
    );
  }

  listPublicationOrders(organizationId: string, tournamentId: string): Promise<PublicationOrder[]> {
    return firstValueFrom(
      this.http.get<PublicationOrder[]>(
        `${this.base(organizationId)}/${tournamentId}/publication-orders`,
      ),
    );
  }

  unpublish(organizationId: string, tournamentId: string): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.post<TournamentDetail>(
        `${this.base(organizationId)}/${tournamentId}/unpublish`,
        {},
      ),
    );
  }

  archive(organizationId: string, tournamentId: string): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.post<TournamentDetail>(`${this.base(organizationId)}/${tournamentId}/archive`, {}),
    );
  }

  unarchive(organizationId: string, tournamentId: string): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.post<TournamentDetail>(
        `${this.base(organizationId)}/${tournamentId}/unarchive`,
        {},
      ),
    );
  }

  duplicate(
    organizationId: string,
    tournamentId: string,
    name?: string,
  ): Promise<TournamentDetail> {
    return firstValueFrom(
      this.http.post<TournamentDetail>(`${this.base(organizationId)}/${tournamentId}/duplicate`, {
        name,
      }),
    );
  }

  listCategories(organizationId: string, tournamentId: string): Promise<Category[]> {
    return firstValueFrom(
      this.http.get<Category[]>(`${this.base(organizationId)}/${tournamentId}/categories`),
    );
  }

  createCategory(
    organizationId: string,
    tournamentId: string,
    name: string,
    registrationFeeCents?: number,
    registrationFeeCurrency?: string,
  ): Promise<Category> {
    return firstValueFrom(
      this.http.post<Category>(`${this.base(organizationId)}/${tournamentId}/categories`, {
        name,
        registrationFeeCents,
        registrationFeeCurrency,
      }),
    );
  }

  updateCategoryFee(
    organizationId: string,
    tournamentId: string,
    categoryId: string,
    registrationFeeCents: number | null,
    registrationFeeCurrency?: string,
  ): Promise<Category> {
    return firstValueFrom(
      this.http.patch<Category>(
        `${this.base(organizationId)}/${tournamentId}/categories/${categoryId}`,
        { registrationFeeCents, registrationFeeCurrency },
      ),
    );
  }

  /** Places for pre-registrations; null = unlimited. */
  updateCategoryCapacity(
    organizationId: string,
    tournamentId: string,
    categoryId: string,
    maxTeams: number | null,
  ): Promise<Category> {
    return firstValueFrom(
      this.http.patch<Category>(
        `${this.base(organizationId)}/${tournamentId}/categories/${categoryId}`,
        { maxTeams },
      ),
    );
  }

  updateCategory(
    organizationId: string,
    tournamentId: string,
    categoryId: string,
    name: string,
  ): Promise<Category> {
    return firstValueFrom(
      this.http.patch<Category>(
        `${this.base(organizationId)}/${tournamentId}/categories/${categoryId}`,
        { name },
      ),
    );
  }

  deleteCategory(organizationId: string, tournamentId: string, categoryId: string): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(
        `${this.base(organizationId)}/${tournamentId}/categories/${categoryId}`,
      ),
    );
  }

  createDivision(
    organizationId: string,
    tournamentId: string,
    categoryId: string,
    name: string,
    colorHex?: string,
  ): Promise<Division> {
    return firstValueFrom(
      this.http.post<Division>(
        `${this.base(organizationId)}/${tournamentId}/categories/${categoryId}/divisions`,
        { name, colorHex },
      ),
    );
  }

  deleteDivision(organizationId: string, tournamentId: string, divisionId: string): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(
        `${this.base(organizationId)}/${tournamentId}/divisions/${divisionId}`,
      ),
    );
  }

  listVenues(organizationId: string, tournamentId: string): Promise<Venue[]> {
    return firstValueFrom(
      this.http.get<Venue[]>(`${this.base(organizationId)}/${tournamentId}/venues`),
    );
  }

  createVenue(
    organizationId: string,
    tournamentId: string,
    payload: { name: string; address?: string },
  ): Promise<Venue> {
    return firstValueFrom(
      this.http.post<Venue>(`${this.base(organizationId)}/${tournamentId}/venues`, payload),
    );
  }

  updateVenue(
    organizationId: string,
    tournamentId: string,
    venueId: string,
    payload: { name?: string; address?: string },
  ): Promise<Venue> {
    return firstValueFrom(
      this.http.patch<Venue>(
        `${this.base(organizationId)}/${tournamentId}/venues/${venueId}`,
        payload,
      ),
    );
  }

  deleteVenue(organizationId: string, tournamentId: string, venueId: string): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(`${this.base(organizationId)}/${tournamentId}/venues/${venueId}`),
    );
  }

  createField(
    organizationId: string,
    tournamentId: string,
    venueId: string,
    payload: { name: string; surface?: string },
  ): Promise<Field> {
    return firstValueFrom(
      this.http.post<Field>(
        `${this.base(organizationId)}/${tournamentId}/venues/${venueId}/fields`,
        payload,
      ),
    );
  }

  updateField(
    organizationId: string,
    tournamentId: string,
    fieldId: string,
    payload: { name: string },
  ): Promise<Field> {
    return firstValueFrom(
      this.http.patch<Field>(
        `${this.base(organizationId)}/${tournamentId}/fields/${fieldId}`,
        payload,
      ),
    );
  }

  deleteField(organizationId: string, tournamentId: string, fieldId: string): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(`${this.base(organizationId)}/${tournamentId}/fields/${fieldId}`),
    );
  }

  listAdministrators(
    organizationId: string,
    tournamentId: string,
  ): Promise<TournamentAdministrator[]> {
    return firstValueFrom(
      this.http.get<TournamentAdministrator[]>(
        `${this.base(organizationId)}/${tournamentId}/administrators`,
      ),
    );
  }

  addAdministrator(
    organizationId: string,
    tournamentId: string,
    email: string,
    permissionKeys: string[],
  ): Promise<TournamentAdministrator> {
    return firstValueFrom(
      this.http.post<TournamentAdministrator>(
        `${this.base(organizationId)}/${tournamentId}/administrators`,
        { email, permissionKeys },
      ),
    );
  }

  updateAdministratorPermissions(
    organizationId: string,
    tournamentId: string,
    administratorId: string,
    permissionKeys: string[],
  ): Promise<TournamentAdministrator> {
    return firstValueFrom(
      this.http.patch<TournamentAdministrator>(
        `${this.base(organizationId)}/${tournamentId}/administrators/${administratorId}`,
        { permissionKeys },
      ),
    );
  }

  removeAdministrator(
    organizationId: string,
    tournamentId: string,
    administratorId: string,
  ): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(
        `${this.base(organizationId)}/${tournamentId}/administrators/${administratorId}`,
      ),
    );
  }
}
