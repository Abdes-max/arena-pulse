import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { PublicApiService } from 'api-client';
import { TranslocoPipe } from '@jsverse/transloco';

@Component({
  selector: 'app-confirm-guest-registration-page',
  imports: [RouterLink, TranslocoPipe],
  template: `
    <main class="confirmation">
      @if (state() === 'loading') {
        <h1>{{ 'registerForm.confirming' | transloco }}</h1>
      } @else if (state() === 'success') {
        <h1>{{ 'registerForm.confirmedTitle' | transloco }}</h1>
        <p>{{ 'registerForm.confirmedBody' | transloco }}</p>
        <a
          [routerLink]="['/reset-password', passwordSetupToken()]"
          [queryParams]="{ returnUrl: '/' + tournamentSlug() }"
          >{{ 'registerForm.setPassword' | transloco }}</a
        >
      } @else {
        <h1>{{ 'registerForm.confirmFailedTitle' | transloco }}</h1>
        <p>{{ 'registerForm.confirmFailedBody' | transloco }}</p>
      }
    </main>
  `,
  styles: [
    `
      .confirmation {
        max-width: 640px;
        margin: 5rem auto;
        padding: 2rem;
      }
    `,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConfirmGuestRegistrationPage {
  private readonly route = inject(ActivatedRoute);
  private readonly api = inject(PublicApiService);
  protected readonly state = signal<'loading' | 'success' | 'error'>('loading');
  protected readonly passwordSetupToken = signal('');
  protected readonly tournamentSlug = signal('');

  constructor() {
    void this.confirm();
  }

  private async confirm(): Promise<void> {
    const token = this.route.snapshot.paramMap.get('token');
    if (!token) {
      this.state.set('error');
      return;
    }
    try {
      const result = await this.api.confirmGuestRegistration(token);
      this.passwordSetupToken.set(result.passwordSetupToken);
      this.tournamentSlug.set(result.tournamentSlug);
      this.state.set('success');
    } catch {
      this.state.set('error');
    }
  }
}
