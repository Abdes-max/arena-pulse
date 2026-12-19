import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import {
  OrganizationMember,
  OrganizationRole,
  OrganizationSubscriptionStatus,
  PendingInvitation,
  SubscribeResult,
  SubscriptionHistoryEntry,
  LaunchPromoStatus,
  TournamentGrant,
} from './models';

@Injectable({ providedIn: 'root' })
export class OrganizationsService {
  private readonly http = inject(HttpClient);

  listMembers(organizationId: string): Promise<OrganizationMember[]> {
    return firstValueFrom(
      this.http.get<OrganizationMember[]>(
        `${environment.apiUrl}/organizations/${organizationId}/members`,
      ),
    );
  }

  changeRole(organizationId: string, memberId: string, role: OrganizationRole): Promise<void> {
    return firstValueFrom(
      this.http.patch<void>(
        `${environment.apiUrl}/organizations/${organizationId}/members/${memberId}`,
        {
          role,
        },
      ),
    );
  }

  removeMember(organizationId: string, memberId: string): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(
        `${environment.apiUrl}/organizations/${organizationId}/members/${memberId}`,
      ),
    );
  }

  /** A collaborator's tournaments and rights (organization admins only). */
  getTournamentAccess(organizationId: string, userId: string): Promise<TournamentGrant[]> {
    return firstValueFrom(
      this.http.get<TournamentGrant[]>(
        `${environment.apiUrl}/organizations/${organizationId}/members/${userId}/tournament-access`,
      ),
    );
  }

  /** Replaces all of a collaborator's tournament access at once. */
  setTournamentAccess(
    organizationId: string,
    userId: string,
    grants: TournamentGrant[],
  ): Promise<TournamentGrant[]> {
    return firstValueFrom(
      this.http.put<TournamentGrant[]>(
        `${environment.apiUrl}/organizations/${organizationId}/members/${userId}/tournament-access`,
        { grants },
      ),
    );
  }

  listPendingInvitations(organizationId: string): Promise<PendingInvitation[]> {
    return firstValueFrom(
      this.http.get<PendingInvitation[]>(
        `${environment.apiUrl}/organizations/${organizationId}/invitations`,
      ),
    );
  }

  invite(
    organizationId: string,
    email: string,
    role: OrganizationRole,
    tournamentGrants: TournamentGrant[] = [],
  ): Promise<PendingInvitation> {
    return firstValueFrom(
      this.http.post<PendingInvitation>(
        `${environment.apiUrl}/organizations/${organizationId}/invitations`,
        {
          email,
          role,
          tournamentGrants,
        },
      ),
    );
  }

  revokeInvitation(organizationId: string, invitationId: string): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(
        `${environment.apiUrl}/organizations/${organizationId}/invitations/${invitationId}`,
      ),
    );
  }

  getSubscriptionStatus(organizationId: string): Promise<OrganizationSubscriptionStatus> {
    return firstValueFrom(
      this.http.get<OrganizationSubscriptionStatus>(
        `${environment.apiUrl}/organizations/${organizationId}/subscription`,
      ),
    );
  }

  subscribe(organizationId: string): Promise<SubscribeResult> {
    return firstValueFrom(
      this.http.post<SubscribeResult>(
        `${environment.apiUrl}/organizations/${organizationId}/subscription`,
        {},
      ),
    );
  }

  /**
   * Called from the "subscription success" page (session_id is already on
   * its URL, since Stripe appends it to the checkoutUrl's successUrl) --
   * verifies the payment directly against Stripe instead of only ever
   * polling the subscription status and hoping the webhook already landed.
   * Always returns the current status, active or not -- never an error,
   * safe to call unconditionally.
   */
  confirmSubscriptionPayment(
    organizationId: string,
    sessionId: string,
  ): Promise<OrganizationSubscriptionStatus> {
    return firstValueFrom(
      this.http.post<OrganizationSubscriptionStatus>(
        `${environment.apiUrl}/organizations/${organizationId}/subscription/confirm`,
        { sessionId },
      ),
    );
  }

  listSubscriptionHistory(organizationId: string): Promise<SubscriptionHistoryEntry[]> {
    return firstValueFrom(
      this.http.get<SubscriptionHistoryEntry[]>(
        `${environment.apiUrl}/organizations/${organizationId}/subscription/history`,
      ),
    );
  }

  getLaunchPromoStatus(organizationId: string): Promise<LaunchPromoStatus> {
    return firstValueFrom(
      this.http.get<LaunchPromoStatus>(
        `${environment.apiUrl}/organizations/${organizationId}/launch-promo`,
      ),
    );
  }

  redeemLaunchPromo(organizationId: string, code: string): Promise<LaunchPromoStatus> {
    return firstValueFrom(
      this.http.post<LaunchPromoStatus>(
        `${environment.apiUrl}/organizations/${organizationId}/launch-promo`,
        { code },
      ),
    );
  }
}
