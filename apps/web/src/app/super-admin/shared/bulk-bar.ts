import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { Button } from 'design-system';

/** Bar above a super-admin table while rows are checked: count, projected actions, clear. */
@Component({
  selector: 'app-super-admin-bulk-bar',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="bulk-bar" role="region" aria-label="Actions sur la sélection">
      <span class="bulk-bar__count" aria-live="polite">
        {{ count() }} sélectionné{{ count() > 1 ? 's' : '' }}
      </span>
      <div class="bulk-bar__actions"><ng-content /></div>
      <ap-button
        type="button"
        variant="ghost"
        size="sm"
        [disabled]="busy()"
        (click)="selectionCleared.emit()"
      >
        Tout désélectionner
      </ap-button>
    </div>
  `,
  styles: `
    .bulk-bar {
      position: sticky;
      top: var(--ap-space-2);
      z-index: 2;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--ap-space-3);
      margin-bottom: var(--ap-space-3);
      padding: var(--ap-space-3) var(--ap-space-4);
      background: var(--ap-color-surface);
      border: var(--ap-border-width) solid var(--ap-color-primary);
      border-radius: var(--ap-radius-lg);
    }
    .bulk-bar__count {
      font-weight: 600;
    }
    .bulk-bar__actions {
      flex: 1;
      display: flex;
      flex-wrap: wrap;
      gap: var(--ap-space-2);
    }
  `,
})
export class SuperAdminBulkBar {
  readonly count = input.required<number>();
  readonly busy = input(false);
  readonly selectionCleared = output<void>();
}
