import { HttpClient, HttpContext } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { SILENT_FEEDBACK } from '../../core/feedback.interceptor';
import {
  SuperAdminOrganizationDetail,
  SuperAdminOrganizationRow,
  SuperAdminPaymentRow,
  SuperAdminStats,
  SuperAdminTournamentDetail,
  SuperAdminTournamentRow,
  SuperAdminUserRow,
} from './models';

@Injectable({ providedIn: 'root' })
export class SuperAdminService {
  private readonly http = inject(HttpClient);
  private readonly base = `${environment.apiUrl}/super-admin`;

  /** Bulk actions: one summary snackbar instead of one per request (see runBulk). */
  private context(silent: boolean): HttpContext {
    return new HttpContext().set(SILENT_FEEDBACK, silent);
  }

  getStats(
    params: { period?: string; from?: string; to?: string; includeTest?: string } = {},
  ): Promise<SuperAdminStats> {
    return firstValueFrom(
      this.http.get<SuperAdminStats>(`${this.base}/stats`, { params: { ...params } }),
    );
  }

  listOrganizations(): Promise<SuperAdminOrganizationRow[]> {
    return firstValueFrom(this.http.get<SuperAdminOrganizationRow[]>(`${this.base}/organizations`));
  }

  getOrganization(organizationId: string): Promise<SuperAdminOrganizationDetail> {
    return firstValueFrom(
      this.http.get<SuperAdminOrganizationDetail>(`${this.base}/organizations/${organizationId}`),
    );
  }

  renameOrganization(organizationId: string, name: string): Promise<{ name: string }> {
    return firstValueFrom(
      this.http.patch<{ name: string }>(`${this.base}/organizations/${organizationId}`, { name }),
    );
  }

  /** Refused (409) when it would leave the organization without an admin. */
  changeMemberRole(
    organizationId: string,
    memberId: string,
    role: 'ORG_ADMIN' | 'ORG_MEMBER',
  ): Promise<{ role: 'ORG_ADMIN' | 'ORG_MEMBER' }> {
    return firstValueFrom(
      this.http.patch<{ role: 'ORG_ADMIN' | 'ORG_MEMBER' }>(
        `${this.base}/organizations/${organizationId}/members/${memberId}`,
        { role },
      ),
    );
  }

  /** Takes the person out of the organization; their account stays. */
  removeMember(organizationId: string, memberId: string): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(`${this.base}/organizations/${organizationId}/members/${memberId}`),
    );
  }

  suspendOrganization(organizationId: string, silent = false): Promise<void> {
    return firstValueFrom(
      this.http.post<void>(
        `${this.base}/organizations/${organizationId}/suspend`,
        {},
        { context: this.context(silent) },
      ),
    );
  }

  /** Flags (or unflags) a demo / test organization, left out of the dashboard figures by default. */
  setOrganizationTest(organizationId: string, isTest: boolean, silent = false): Promise<void> {
    return firstValueFrom(
      this.http.post<void>(
        `${this.base}/organizations/${organizationId}/${isTest ? 'mark-test' : 'unmark-test'}`,
        {},
        { context: this.context(silent) },
      ),
    );
  }

  reactivateOrganization(organizationId: string, silent = false): Promise<void> {
    return firstValueFrom(
      this.http.post<void>(
        `${this.base}/organizations/${organizationId}/reactivate`,
        {},
        { context: this.context(silent) },
      ),
    );
  }

  /** Deletes the organization and everything under it (tournaments, teams, players, etc.) -- unconditional, no "last admin" guard (see SuperAdminOrganizationsService.deleteOrganizationCascade server-side). */
  deleteOrganization(organizationId: string, confirmation: string, silent = false): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(`${this.base}/organizations/${organizationId}`, {
        body: { confirmation },
        context: this.context(silent),
      }),
    );
  }

  listUsers(): Promise<SuperAdminUserRow[]> {
    return firstValueFrom(this.http.get<SuperAdminUserRow[]>(`${this.base}/users`));
  }

  /** A new email goes back to "not verified" and gets a verification link. */
  updateUser(
    userId: string,
    changes: { firstName?: string; lastName?: string; email?: string },
  ): Promise<{
    firstName: string;
    lastName: string;
    email: string;
    emailVerifiedAt: string | null;
  }> {
    return firstValueFrom(
      this.http.patch<{
        firstName: string;
        lastName: string;
        email: string;
        emailVerifiedAt: string | null;
      }>(`${this.base}/users/${userId}`, changes),
    );
  }

  verifyUserEmail(userId: string, silent = false): Promise<void> {
    return firstValueFrom(
      this.http.post<void>(
        `${this.base}/users/${userId}/verify-email`,
        {},
        { context: this.context(silent) },
      ),
    );
  }

  /** Cascades any organization this account is the sole member of; blocked (409) if it's the last admin of a multi-member organization. */
  deleteUser(userId: string, confirmation: string, silent = false): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(`${this.base}/users/${userId}`, {
        body: { confirmation },
        context: this.context(silent),
      }),
    );
  }

  listTournaments(): Promise<SuperAdminTournamentRow[]> {
    return firstValueFrom(this.http.get<SuperAdminTournamentRow[]>(`${this.base}/tournaments`));
  }

  getTournament(tournamentId: string): Promise<SuperAdminTournamentDetail> {
    return firstValueFrom(
      this.http.get<SuperAdminTournamentDetail>(`${this.base}/tournaments/${tournamentId}`),
    );
  }

  /** Assistance: a 2 h session in this tournament's admin, as its organizer. */
  startSupportSession(tournamentId: string): Promise<{
    accessToken: string;
    expiresIn: number;
    organizationId: string;
    tournamentId: string;
    organizerEmail: string;
    organizerName: string;
  }> {
    return firstValueFrom(
      this.http.post<{
        accessToken: string;
        expiresIn: number;
        organizationId: string;
        tournamentId: string;
        organizerEmail: string;
        organizerName: string;
      }>(`${this.base}/tournaments/${tournamentId}/support-session`, {}),
    );
  }

  deleteTournament(tournamentId: string, confirmation: string, silent = false): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(`${this.base}/tournaments/${tournamentId}`, {
        body: { confirmation },
        context: this.context(silent),
      }),
    );
  }

  /** Cascades the team's players (Prisma onDelete: Cascade). */
  deleteTeam(tournamentId: string, teamId: string, confirmation: string): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(`${this.base}/tournaments/${tournamentId}/teams/${teamId}`, {
        body: { confirmation },
      }),
    );
  }

  deletePlayer(
    tournamentId: string,
    teamId: string,
    playerId: string,
    confirmation: string,
  ): Promise<void> {
    return firstValueFrom(
      this.http.delete<void>(
        `${this.base}/tournaments/${tournamentId}/teams/${teamId}/players/${playerId}`,
        { body: { confirmation } },
      ),
    );
  }

  listPayments(): Promise<SuperAdminPaymentRow[]> {
    return firstValueFrom(this.http.get<SuperAdminPaymentRow[]>(`${this.base}/payments`));
  }

  annotatePayment(type: string, id: string, note: string): Promise<void> {
    return firstValueFrom(
      this.http.post<void>(`${this.base}/payments/${type}/${id}/annotate`, { note }),
    );
  }
}
