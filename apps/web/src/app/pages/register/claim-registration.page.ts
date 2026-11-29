import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { TranslocoPipe } from '@jsverse/transloco';
import { PublicApiService } from 'api-client';
import { Button } from 'design-system';

@Component({
  selector: 'app-claim-registration',
  imports: [Button, RouterLink, TranslocoPipe],
  template: `
    <main class="register-page">
      <section class="register-page__block">
        <h1>{{ 'registerForm.claimTitle' | transloco }}</h1>
        @if (result() === 'success') {
          <p>{{ 'registerForm.claimSuccess' | transloco }}</p>
          <a routerLink="/espace-responsable">{{ 'myRegistrations.title' | transloco }}</a>
        } @else {
          @if (result() === 'error') {
            <p role="alert">{{ 'registerForm.claimError' | transloco }}</p>
          }
          <ap-button [disabled]="submitting()" (click)="claim()">
            {{ 'registerForm.claimAction' | transloco }}
          </ap-button>
        }
      </section>
    </main>
  `,
  styleUrl: './register.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ClaimRegistrationPage {
  private readonly route = inject(ActivatedRoute);
  private readonly api = inject(PublicApiService);
  protected readonly result = signal<'success' | 'error' | null>(null);
  protected readonly submitting = signal(false);

  protected async claim(): Promise<void> {
    const token = this.route.snapshot.paramMap.get('token');
    if (!token || this.submitting()) {
      return;
    }
    this.submitting.set(true);
    try {
      await this.api.claimRegistration(token);
      this.result.set('success');
    } catch {
      this.result.set('error');
    } finally {
      this.submitting.set(false);
    }
  }
}
