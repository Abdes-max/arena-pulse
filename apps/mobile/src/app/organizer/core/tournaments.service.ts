import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { HeaderBackgroundPreset } from 'shared-models';
import { environment } from '../../../environments/environment';
import {
  CreateTournamentPayload,
  IapProductId,
  OrganizerTournament,
  PremiumFeaturesStatus,
  PublicationQuote,
  PublicTheme,
  PublishPendingPayment,
  PublishTournamentResult,
} from './models';

// Mirrors the relevant subset of
// apps/web/src/app/admin/core/tournaments.service.ts (see models.ts's
// comment on why this is a deliberate port, not a shared lib) -- against the
// same /organizations/:id/tournaments/* endpoints. Only what the creation
// wizard + "Mes tournois" list actually use: the richer surface (venues,
// fields, sponsors, referees, publication orders...) stays admin-web-only
// for now, out of this wizard's scope.
@Injectable({ providedIn: 'root' })
export class OrganizerTournamentsService {
  private readonly http = inject(HttpClient);

  private base(organizationId: string): string {
    return `${environment.apiUrl}/organizations/${organizationId}/tournaments`;
  }

  listTournaments(organizationId: string): Promise<OrganizerTournament[]> {
    return firstValueFrom(this.http.get<OrganizerTournament[]>(this.base(organizationId)));
  }

  /** For the edit-mode wizard's preload (tournament-wizard.page.ts) -- same detail shape as the list/create/update responses above, just fetched by id. */
  getTournament(organizationId: string, tournamentId: string): Promise<OrganizerTournament> {
    return firstValueFrom(
      this.http.get<OrganizerTournament>(`${this.base(organizationId)}/${tournamentId}`),
    );
  }

  createTournament(
    organizationId: string,
    payload: CreateTournamentPayload,
  ): Promise<OrganizerTournament> {
    return firstValueFrom(this.http.post<OrganizerTournament>(this.base(organizationId), payload));
  }

  /** One-call plateau: tournament, "Équipe N" placeholder teams, fields, pools and calendar (QuickPlateauService, apps/api). */
  createQuickPlateau(
    organizationId: string,
    payload: {
      name: string;
      sportId: string;
      date: string;
      startDateTime: string;
      teamCount: number;
      fieldCount: number;
      matchDurationMinutes: number;
      breakDurationMinutes: number;
      breakBetweenPhasesMinutes?: number;
      poolCount?: number;
      withFinal?: boolean;
      knockoutSize?: number;
      thirdPlaceMatch?: boolean;
      categoryName?: string;
      format?: string;
      venueName?: string;
      venueAddress?: string;
    },
  ): Promise<OrganizerTournament> {
    return firstValueFrom(
      this.http.post<OrganizerTournament>(`${this.base(organizationId)}/quick-plateau`, payload),
    );
  }

  uploadLogo(
    organizationId: string,
    tournamentId: string,
    file: File,
  ): Promise<OrganizerTournament> {
    const formData = new FormData();
    formData.append('logo', file);
    return firstValueFrom(
      this.http.post<OrganizerTournament>(
        `${this.base(organizationId)}/${tournamentId}/logo`,
        formData,
      ),
    );
  }

  setHeaderBackgroundPreset(
    organizationId: string,
    tournamentId: string,
    preset: HeaderBackgroundPreset,
  ): Promise<OrganizerTournament> {
    return firstValueFrom(
      this.http.put<OrganizerTournament>(
        `${this.base(organizationId)}/${tournamentId}/header-background/preset`,
        { preset },
      ),
    );
  }

  uploadHeaderBackground(
    organizationId: string,
    tournamentId: string,
    file: File,
  ): Promise<OrganizerTournament> {
    const formData = new FormData();
    formData.append('headerBackground', file);
    return firstValueFrom(
      this.http.post<OrganizerTournament>(
        `${this.base(organizationId)}/${tournamentId}/header-background`,
        formData,
      ),
    );
  }

  getPremiumFeatures(organizationId: string, tournamentId: string): Promise<PremiumFeaturesStatus> {
    return firstValueFrom(
      this.http.get<PremiumFeaturesStatus>(
        `${this.base(organizationId)}/${tournamentId}/premium-features`,
      ),
    );
  }

  updateTournament(
    organizationId: string,
    tournamentId: string,
    // name/sportId/isOnline added for the edit-mode wizard's Infos step --
    // apps/api's UpdateTournamentDto already accepted them, this payload
    // type just hadn't needed to name them yet (create-only wizard always
    // set these at creation time, never patched them after).
    payload: {
      name?: string;
      sportId?: string;
      isOnline?: boolean;
      isListed?: boolean;
      theme?: PublicTheme;
      // '' unlinks the organizing club.
      organizerClubId?: string;
      startDate?: string | null;
      endDate?: string | null;
      format?: string | null;
      divisionsAsSeparateCompetitions?: boolean;
    },
  ): Promise<OrganizerTournament> {
    return firstValueFrom(
      this.http.patch<OrganizerTournament>(`${this.base(organizationId)}/${tournamentId}`, payload),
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

  /**
   * Pays for the tier a blocked team addition needs (403
   * PUBLICATION_TIER_EXCEEDED), priced against the current count plus
   * `additionalTeams` -- plain publish() would price against the count that
   * hasn't grown yet. Same endpoint as apps/web's team list.
   */
  payForTeamAdditionTier(
    organizationId: string,
    tournamentId: string,
    additionalTeams: number,
  ): Promise<{ status: 'PUBLISHED' } | PublishPendingPayment> {
    return firstValueFrom(
      this.http.post<{ status: 'PUBLISHED' } | PublishPendingPayment>(
        `${this.base(organizationId)}/${tournamentId}/publish/upgrade`,
        { additionalTeams },
      ),
    );
  }

  /** Edit-mode wizard's "Dépublier" action (Publication step) -- a published tournament stops being publicly reachable but keeps all its data, same as apps/web's own unpublish button. */
  /** What publishing right now would cost (0 = covered by what's already paid). */
  getPublicationQuote(organizationId: string, tournamentId: string): Promise<PublicationQuote> {
    return firstValueFrom(
      this.http.get<PublicationQuote>(`${this.base(organizationId)}/${tournamentId}/publish/quote`),
    );
  }

  /** Closes the tournament (hidden from the public site); unarchive brings it back as a draft. */
  archive(organizationId: string, tournamentId: string): Promise<OrganizerTournament> {
    return firstValueFrom(
      this.http.post<OrganizerTournament>(
        `${this.base(organizationId)}/${tournamentId}/archive`,
        {},
      ),
    );
  }

  unarchive(organizationId: string, tournamentId: string): Promise<OrganizerTournament> {
    return firstValueFrom(
      this.http.post<OrganizerTournament>(
        `${this.base(organizationId)}/${tournamentId}/unarchive`,
        {},
      ),
    );
  }

  unpublish(organizationId: string, tournamentId: string): Promise<OrganizerTournament> {
    return firstValueFrom(
      this.http.post<OrganizerTournament>(
        `${this.base(organizationId)}/${tournamentId}/unpublish`,
        {},
      ),
    );
  }

  /** See apps/web's own confirmPublicationPayment: safe to call unconditionally, always returns the tournament's current state. */
  confirmPublicationPayment(
    organizationId: string,
    tournamentId: string,
    sessionId: string,
  ): Promise<OrganizerTournament> {
    return firstValueFrom(
      this.http.post<OrganizerTournament>(
        `${this.base(organizationId)}/${tournamentId}/publish/confirm`,
        { sessionId },
      ),
    );
  }

  /**
   * iOS counterpart of confirmPublicationPayment above -- called right
   * after IapService.purchase() reports StoreKit success, never before
   * (see submitPublish()'s own comment). The backend independently
   * re-verifies the purchase against RevenueCat's own records rather than
   * trusting this call's mere existence, so there's no transaction id or
   * receipt to pass here -- just which product was bought.
   */
  confirmPublicationPaymentViaIap(
    organizationId: string,
    tournamentId: string,
    productId: IapProductId,
  ): Promise<OrganizerTournament> {
    return firstValueFrom(
      this.http.post<OrganizerTournament>(
        `${this.base(organizationId)}/${tournamentId}/publish/confirm-iap`,
        { productId },
      ),
    );
  }
}
