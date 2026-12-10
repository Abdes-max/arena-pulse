import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

/**
 * A filling bar with its count -- "Inscriptions U13 · 12/16", then a note
 * ("4 places restantes · clôture samedi"). Fills up once on display, then a
 * light sweeps along the filled part while places remain. `compact` puts it
 * all on one line ("U13 ▓▓▓░ 12/16"), for a list inside a card.
 */
@Component({
  selector: 'ap-fill-bar',
  templateUrl: './fill-bar.html',
  styleUrl: './fill-bar.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FillBar {
  readonly label = input.required<string>();
  readonly filled = input.required<number>();
  readonly total = input.required<number>();
  readonly note = input<string | null>(null);
  /** One line (name, thin bar, count) with no box, for a list inside a card. */
  readonly compact = input(false);

  protected readonly percent = computed(() => {
    const total = this.total();
    return total > 0 ? Math.min(100, Math.max(0, (this.filled() / total) * 100)) : 0;
  });
  protected readonly full = computed(() => this.total() > 0 && this.filled() >= this.total());
  /** 80 % or more taken, not full yet: the count turns amber. */
  protected readonly nearlyFull = computed(() => !this.full() && this.percent() >= 80);
}
