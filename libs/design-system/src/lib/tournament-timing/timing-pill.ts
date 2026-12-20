import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { DESIGN_SYSTEM_LABEL } from 'design-tokens';
import { tournamentTiming } from './tournament-timing';

/**
 * « À venir » / « En cours » / « Passé » pill (info blue / warning orange /
 * muted), computed from a tournament's dates -- see tournamentTiming. Same
 * pill on the search cards (ap-tournament-card), the « En ce moment »
 * marquee, the tournament headers and the organizer lists. Renders nothing
 * without any date. `tone="dark"` for dark backgrounds (hero, header).
 */
@Component({
  selector: 'ap-timing-pill',
  template: `@if (label(); as text) {
    <span class="ap-timing-pill ap-timing-pill--{{ timing() }}" [attr.data-tone]="tone()">{{
      text
    }}</span>
  }`,
  styleUrl: './timing-pill.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TimingPill {
  readonly startDate = input<string | null | undefined>(null);
  readonly endDate = input<string | null | undefined>(null);
  readonly lastMatchDate = input<string | null | undefined>(null);
  readonly tone = input<'default' | 'dark'>('default');

  private readonly appLabel = inject(DESIGN_SYSTEM_LABEL, { optional: true });

  protected readonly timing = computed(() =>
    tournamentTiming(this.startDate(), this.endDate(), this.lastMatchDate()),
  );

  protected readonly label = computed(() => {
    const timing = this.timing();
    if (!timing) {
      return null;
    }
    const fallback = { upcoming: 'À venir', ongoing: 'En cours', past: 'Passé' }[timing];
    return this.appLabel?.(timing) ?? fallback;
  });
}
