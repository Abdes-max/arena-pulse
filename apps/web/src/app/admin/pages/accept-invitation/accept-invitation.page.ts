import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { Button, TextField } from 'design-system';
import { AuthService } from '../../core/auth.service';
import { InvitationsService } from '../../core/invitations.service';
import { InvitationLookup } from '../../core/models';
import { showErrorsInSnackbar } from '../../../core/error-snackbar';

type PageState =
  | 'loading'
  | 'error'
  | 'new-account'
  | 'log-in-required'
  // Signed in, but with another account than the invited one.
  | 'wrong-account'
  | 'ready-to-accept';

@Component({
  selector: 'app-accept-invitation-page',
  imports: [ReactiveFormsModule, Button, TextField, TranslocoPipe],
  templateUrl: './accept-invitation.page.html',
  styleUrl: './accept-invitation.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AcceptInvitationPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly formBuilder = inject(FormBuilder);
  private readonly invitationsService = inject(InvitationsService);
  protected readonly authService = inject(AuthService);

  protected readonly token = this.route.snapshot.paramMap.get('token')!;

  protected readonly state = signal<PageState>('loading');
  protected readonly invitation = signal<InvitationLookup | null>(null);
  protected readonly submitting = signal(false);
  protected readonly errorMessage = signal<string | null>(null);
  // Anomalies show in the red snackbar, not inline (see showErrorsInSnackbar).
  private readonly errorSnackbar = showErrorsInSnackbar(this.errorMessage);

  protected readonly form = this.formBuilder.nonNullable.group({
    firstName: ['', Validators.required],
    lastName: ['', Validators.required],
    password: ['', [Validators.required, Validators.minLength(10)]],
  });

  constructor() {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const invitation = await this.invitationsService.lookup(this.token);
      this.invitation.set(invitation);
      if (invitation.requiresNewAccount) {
        this.state.set('new-account');
      } else if (sameEmail(this.authService.currentUser()?.email, invitation.email)) {
        this.state.set('ready-to-accept');
      } else if (this.authService.isAuthenticated()) {
        this.state.set('wrong-account');
      } else {
        this.state.set('log-in-required');
      }
    } catch {
      this.state.set('error');
    }
  }

  protected async submitNewAccount(): Promise<void> {
    if (this.form.invalid || this.submitting()) {
      return;
    }
    this.submitting.set(true);
    this.errorMessage.set(null);
    try {
      const response = await this.invitationsService.accept(this.token, this.form.getRawValue());
      this.authService.setActiveOrganization(response.organization.id);
      if (response.accessToken) {
        await this.authService.applyAccessToken(response.accessToken);
      }
      await this.router.navigateByUrl('/admin/tournaments');
    } catch {
      this.errorMessage.set('admin.auth.acceptInvitation.errorGeneric');
    } finally {
      this.submitting.set(false);
    }
  }

  protected async acceptAsCurrentUser(): Promise<void> {
    this.submitting.set(true);
    this.errorMessage.set(null);
    try {
      const response = await this.invitationsService.accept(this.token, {});
      // Lands on the organization just joined, not the account's own one.
      this.authService.setActiveOrganization(response.organization.id);
      await this.authService.loadProfile();
      await this.router.navigateByUrl('/admin/tournaments');
    } catch {
      this.errorMessage.set('admin.auth.acceptInvitation.errorGeneric');
    } finally {
      this.submitting.set(false);
    }
  }

  protected goToLogin(): void {
    void this.router.navigate(['/login'], {
      queryParams: {
        returnUrl: `/accept-invitation/${this.token}`,
        email: this.invitation()?.email ?? null,
      },
    });
  }

  /**
   * The login page sends an already signed-in visitor straight back here:
   * sign out first, then log in with the invited account.
   */
  protected async switchAccount(): Promise<void> {
    this.submitting.set(true);
    try {
      await this.authService.logout();
    } finally {
      this.submitting.set(false);
    }
    this.goToLogin();
  }
}

function sameEmail(a: string | undefined, b: string): boolean {
  return !!a && a.toLowerCase() === b.toLowerCase();
}
