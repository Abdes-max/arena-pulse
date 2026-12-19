import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AdminUiMode, MeResponse, OrganizationSummary, User } from './models';

export interface RegisterPayload {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  /** Optional: without it, a team manager's account (no organization yet). */
  organizationName?: string;
}

export interface RegisterResponse {
  status: 'PENDING_EMAIL_VERIFICATION';
  email: string;
}

// Assistance survives a reload of this tab (sessionStorage: this tab only,
// gone once it closes), otherwise the browser's own organizer cookie would
// silently take over.
const SUPPORT_STORAGE_KEY = 'ta.supportSession';

interface StoredSupportSession {
  accessToken: string;
  organizationId: string;
  tournamentId: string;
  organizerEmail: string;
  expiresAt: number;
}

interface TokenResponse {
  accessToken: string;
  expiresIn: number;
}

const ACTIVE_ORGANIZATION_STORAGE_KEY = 'tournarena.activeOrganization';

function readActiveOrganizationId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_ORGANIZATION_STORAGE_KEY);
  } catch {
    return null;
  }
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);

  private readonly accessToken = signal<string | null>(null);
  private readonly currentUserSignal = signal<User | null>(null);
  private readonly organizationsSignal = signal<OrganizationSummary[]>([]);

  readonly isAuthenticated = computed(() => this.accessToken() !== null);

  /**
   * Assistance: a super-admin acting as this organizer (2 h token, kept for
   * this tab only, never refreshed -- a refresh would swap to whatever real
   * organizer session the browser's cookie holds).
   */
  readonly supportSession = signal<{
    organizationId: string;
    tournamentId: string;
    organizerEmail: string;
    expiresAt: number;
  } | null>(null);
  readonly currentUser = this.currentUserSignal.asReadonly();
  /** The organization the pages work on comes first (see setActiveOrganization). */
  readonly organizations = this.organizationsSignal.asReadonly();
  /** Collaborateurs, Abonnement and tournament creation are for organization admins only. */
  readonly isOrgAdmin = computed(() => this.organizationsSignal()[0]?.role === 'ORG_ADMIN');
  /**
   * One account for organizers and team managers: where it lands by default
   * -- the admin with an organization, the manager's space otherwise.
   */
  readonly homeUrl = computed(() =>
    this.organizationsSignal().length > 0 ? '/admin/tournaments' : '/espace-responsable',
  );

  // Simple mode hides advanced navigation (tabs, form sections) -- display
  // only, every page stays reachable by URL. Anything but an explicit FULL
  // (including the brief moment before the profile loads) reads as simple.
  readonly simpleMode = computed(() => this.currentUserSignal()?.adminUiMode !== 'FULL');

  getAccessToken(): string | null {
    return this.accessToken();
  }

  /** No session is issued anymore -- the account stays unusable until the emailed link is clicked (see verifyEmail below). */
  async register(payload: RegisterPayload): Promise<RegisterResponse> {
    return firstValueFrom(
      this.http.post<RegisterResponse>(`${environment.apiUrl}/auth/register`, payload),
    );
  }

  /** Consumes the token from the verification email and logs the now-verified account in directly. */
  async verifyEmail(token: string): Promise<void> {
    const response = await firstValueFrom(
      this.http.post<TokenResponse>(
        `${environment.apiUrl}/auth/verify-email/${token}`,
        {},
        { withCredentials: true },
      ),
    );
    this.accessToken.set(response.accessToken);
    await this.loadProfile();
  }

  /** Always resolves the same way whether or not the account exists or is already verified -- mirrors the backend's no-leak posture. */
  async resendVerification(email: string): Promise<void> {
    await firstValueFrom(
      // Reuses the login endpoint's body shape purely for its `email` field -- password is ignored server-side.
      this.http.post<void>(`${environment.apiUrl}/auth/resend-verification`, {
        email,
        password: '',
      }),
    );
  }

  /** Always resolves the same way whether or not the account exists -- mirrors the backend's no-leak posture (see AuthService.requestPasswordReset, apps/api). */
  async requestPasswordReset(email: string): Promise<void> {
    await firstValueFrom(
      this.http.post<void>(`${environment.apiUrl}/auth/request-password-reset`, { email }),
    );
  }

  /** Consumes the token from the reset email. No session is issued -- the caller logs in fresh with the new password (see AuthService.resetPassword, apps/api, which also revokes every existing session). */
  async resetPassword(token: string, newPassword: string): Promise<void> {
    await firstValueFrom(
      this.http.post<void>(`${environment.apiUrl}/auth/reset-password`, { token, newPassword }),
    );
  }

  /** rememberMe false: the API sets a session-only refresh cookie (gone once the browser closes). */
  async login(email: string, password: string, rememberMe = true): Promise<void> {
    // a real login replaces any assistance left in this tab
    this.endSupportSession();
    const response = await firstValueFrom(
      this.http.post<TokenResponse>(
        `${environment.apiUrl}/auth/login`,
        { email, password, rememberMe },
        { withCredentials: true },
      ),
    );
    this.accessToken.set(response.accessToken);
    await this.loadProfile();
  }

  /** Restores a session from the httpOnly refresh cookie on app startup. */
  async silentRefresh(): Promise<boolean> {
    if (!this.supportSession()) {
      const stored = readStoredSupportSession();
      if (stored && Date.now() < stored.expiresAt) {
        const { accessToken, ...support } = stored;
        this.supportSession.set(support);
        this.accessToken.set(accessToken);
        try {
          await this.loadProfile();
          return true;
        } catch {
          this.endSupportSession();
          return false;
        }
      }
    }
    const support = this.supportSession();
    if (support) {
      if (Date.now() < support.expiresAt) {
        return true;
      }
      this.endSupportSession();
      return false;
    }
    try {
      const response = await firstValueFrom(
        this.http.post<TokenResponse>(
          `${environment.apiUrl}/auth/refresh`,
          {},
          { withCredentials: true },
        ),
      );
      this.accessToken.set(response.accessToken);
      await this.loadProfile();
      return true;
    } catch {
      this.clearSession();
      return false;
    }
  }

  /** Adopts a token issued outside the usual login flow (e.g. accepting an invitation as a brand-new account). */
  async applyAccessToken(accessToken: string): Promise<void> {
    this.accessToken.set(accessToken);
    await this.loadProfile();
  }

  /** Enters a tournament's admin as its organizer (see the super-admin tournament page). */
  async startSupportSession(session: {
    accessToken: string;
    expiresIn: number;
    organizationId: string;
    tournamentId: string;
    organizerEmail: string;
  }): Promise<void> {
    const support = {
      organizationId: session.organizationId,
      tournamentId: session.tournamentId,
      organizerEmail: session.organizerEmail,
      expiresAt: Date.now() + session.expiresIn * 1000,
    };
    this.supportSession.set(support);
    this.accessToken.set(session.accessToken);
    try {
      sessionStorage.setItem(
        SUPPORT_STORAGE_KEY,
        JSON.stringify({ ...support, accessToken: session.accessToken }),
      );
    } catch {
      // storage blocked: assistance just won't survive a reload
    }
    await this.loadProfile();
  }

  /** Leaves assistance: drops the borrowed session (the real one, if any, comes back on the next refresh). */
  endSupportSession(): void {
    this.supportSession.set(null);
    try {
      sessionStorage.removeItem(SUPPORT_STORAGE_KEY);
    } catch {
      // nothing stored
    }
    this.clearSession();
  }

  async logout(): Promise<void> {
    if (this.supportSession()) {
      this.endSupportSession();
      return;
    }
    try {
      await firstValueFrom(
        this.http.post(`${environment.apiUrl}/auth/logout`, {}, { withCredentials: true }),
      );
    } finally {
      this.clearSession();
    }
  }

  /** Permanent, immediate deletion (see AuthService.deleteAccount server-side) -- the caller is expected to redirect away right after this resolves. */
  /**
   * `confirmation` goes as a query param, not a DELETE body -- see
   * apps/api/src/auth/auth.controller.ts's own comment on why (WKWebView's
   * fetch() silently drops DELETE bodies on-device, found via the mobile
   * app's identical call). Kept consistent here too even though this web
   * app's own desktop-browser fetch never had the problem, so both clients
   * stay identical against the same endpoint contract.
   */
  async deleteAccount(confirmation: string): Promise<void> {
    await firstValueFrom(
      this.http.delete(`${environment.apiUrl}/auth/me`, {
        params: { confirmation },
        withCredentials: true,
      }),
    );
    this.clearSession();
  }

  /** An account without an organization starts organizing (POST /organizations). */
  async createOrganization(name: string): Promise<void> {
    await firstValueFrom(this.http.post(`${environment.apiUrl}/organizations`, { name }));
    await this.loadProfile();
  }

  async loadProfile(): Promise<void> {
    const me = await firstValueFrom(
      this.http.get<MeResponse>(`${environment.apiUrl}/auth/me`, { withCredentials: true }),
    );
    this.currentUserSignal.set({
      id: me.id,
      email: me.email,
      firstName: me.firstName,
      lastName: me.lastName,
      adminUiMode: me.adminUiMode,
    });
    // Pages use organizations()[0]: the assistance session's organization,
    // else the one the user last chose (an account can be admin of its own
    // organization and collaborator in another).
    const firstId = this.supportSession()?.organizationId ?? readActiveOrganizationId();
    this.organizationsSignal.set(
      firstId
        ? [...me.organizations].sort((a, b) => Number(b.id === firstId) - Number(a.id === firstId))
        : me.organizations,
    );
  }

  /** Switches the organization the admin pages work on (remembered on this device). */
  setActiveOrganization(organizationId: string): void {
    try {
      localStorage.setItem(ACTIVE_ORGANIZATION_STORAGE_KEY, organizationId);
    } catch {
      // private browsing: only this session switches
    }
    this.organizationsSignal.update((organizations) =>
      [...organizations].sort(
        (a, b) => Number(b.id === organizationId) - Number(a.id === organizationId),
      ),
    );
  }

  /** Optimistic: the UI switches immediately, and reverts if the save fails. */
  async setAdminUiMode(adminUiMode: AdminUiMode): Promise<void> {
    const user = this.currentUserSignal();
    if (!user || user.adminUiMode === adminUiMode) {
      return;
    }
    this.currentUserSignal.set({ ...user, adminUiMode });
    try {
      await firstValueFrom(
        this.http.patch<MeResponse>(
          `${environment.apiUrl}/auth/me/preferences`,
          { adminUiMode },
          { withCredentials: true },
        ),
      );
    } catch {
      this.currentUserSignal.set(user);
    }
  }

  private clearSession(): void {
    this.accessToken.set(null);
    this.currentUserSignal.set(null);
    this.organizationsSignal.set([]);
  }
}

function readStoredSupportSession(): StoredSupportSession | null {
  try {
    const raw = sessionStorage.getItem(SUPPORT_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<StoredSupportSession>) : null;
    return parsed &&
      typeof parsed.accessToken === 'string' &&
      typeof parsed.organizationId === 'string' &&
      typeof parsed.tournamentId === 'string' &&
      typeof parsed.organizerEmail === 'string' &&
      typeof parsed.expiresAt === 'number'
      ? (parsed as StoredSupportSession)
      : null;
  } catch {
    return null;
  }
}
