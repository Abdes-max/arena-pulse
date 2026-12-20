import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { DESIGN_SYSTEM_LABEL } from 'design-tokens';
import { TimingPill } from '../tournament-timing/timing-pill';

export interface TournamentMarqueeItem {
  id: string;
  slug: string;
  name: string;
  sportName: string;
  startDate: string | null;
  endDate: string | null;
  isOnline: boolean;
  location: string | null;
  // Already resolved to an absolute URL by the caller (AssetUrlService) --
  // this component stays a dumb presenter, same as ap-tournament-card.
  logoUrl: string | null;
  // Shown under the location ("U11 · 8 vs 8"), when known.
  categoryNames?: string[];
  format?: string | null;
  /** End of the last scheduled match, for the À venir / En cours pill (see tournamentTiming). */
  lastMatchDate?: string | null;
  /** « Inscriptions ouvertes (12/15) » / « Complet (16/16) » -- registrationCard(). */
  registrationLabel?: string | null;
  /** Full: the registration line turns red. */
  registrationFull?: boolean;
  /** Winners (logos resolved): « Vainqueur » + logo, else the name -- as on ap-tournament-card. */
  winners?: { teamName: string; logoUrl: string | null }[];
}

/**
 * Auto-scrolling "proof of life" row for the landing/entry hero -- always
 * rendered on the dark Ink & Signal hero (see landing.page.html/
 * tournament-entry.page.html, which scope data-theme/data-mode="dark" on
 * the hero regardless of the page's own light/dark toggle), alternating the
 * signal/ember accent per card for the cool/warm marketing duo. Presentational
 * only, same separation as ap-match-card/ap-tournament-card -- the consuming
 * page decides what a click does via (tournamentClick). Always scrolls,
 * matching the approved landing-proposal artifact, regardless of how many
 * tournaments there are.
 */
@Component({
  selector: 'ap-tournament-marquee',
  imports: [TimingPill],
  templateUrl: './tournament-marquee.html',
  styleUrl: './tournament-marquee.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TournamentMarquee {
  readonly tournaments = input.required<TournamentMarqueeItem[]>();
  readonly tournamentClick = output<TournamentMarqueeItem>();

  // Duplicated so the CSS loop (translateX 0 -> -50%) reads as seamless --
  // the second copy is aria-hidden in the template so screen readers only
  // ever hear each tournament once.
  protected readonly loop = computed(() => {
    const items = this.tournaments();
    return items.length > 0 ? [...items, ...items] : [];
  });

  // Constant scroll speed rather than a fixed duration -- a fixed 90s loop
  // (the original value) barely moved with only 2-3 tournaments, since the
  // track is that much shorter. Scaling with item count keeps the same
  // perceived pace regardless of how many tournaments there are. Floored so
  // a single tournament still loops at a readable, not frantic, pace.
  protected readonly duration = computed(() => Math.max(this.tournaments().length * 3.5, 12));

  private readonly appLabel = inject(DESIGN_SYSTEM_LABEL, { optional: true });

  protected winnersLabel(t: TournamentMarqueeItem): string {
    const key = (t.winners?.length ?? 0) > 1 ? 'winners' : 'winner';
    return this.appLabel?.(key) ?? (key === 'winners' ? 'Vainqueurs' : 'Vainqueur');
  }

  protected accentFor(index: number): 'signal' | 'ember' {
    return index % 2 === 0 ? 'signal' : 'ember';
  }

  /** "U11 · 8 vs 8" -- categories, then the game format. */
  protected detailsLabel(t: TournamentMarqueeItem): string | null {
    return [...(t.categoryNames ?? []), t.format].filter(Boolean).join(' · ') || null;
  }

  protected locationLabel(t: TournamentMarqueeItem): string | null {
    return t.isOnline ? 'En ligne' : t.location;
  }

  protected dateRangeLabel(t: TournamentMarqueeItem): string | null {
    if (!t.startDate) {
      return null;
    }
    const start = this.formatDate(t.startDate);
    if (!t.endDate || t.endDate === t.startDate) {
      return start;
    }
    return `${start} – ${this.formatDate(t.endDate)}`;
  }

  private formatDate(value: string): string {
    return new Date(value).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  }
}
