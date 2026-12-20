import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { DESIGN_SYSTEM_LABEL } from 'design-tokens';

/**
 * One tournament in a public directory (web landing page, mobile
 * tournament-entry page) -- deliberately not clickable itself, same
 * separation as ap-match-card: the consuming page wraps it in whatever
 * navigation element fits its platform (routerLink on web, a button +
 * Router.navigate on mobile, see team-search.page.html on each app).
 */
@Component({
  selector: 'ap-tournament-card',
  templateUrl: './tournament-card.html',
  styleUrl: './tournament-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TournamentCard {
  readonly name = input.required<string>();
  readonly sportName = input.required<string>();
  readonly startDate = input<string | null>(null);
  readonly endDate = input<string | null>(null);
  readonly isOnline = input<boolean>(false);
  readonly location = input<string | null>(null);
  // Already resolved to an absolute URL by the caller (AssetUrlService) --
  // this component stays a dumb presenter, same as every other input here.
  readonly logoUrl = input<string | null>(null);
  // Only set by the public directory search (a listing spanning every
  // organization) -- omitted everywhere else (landing grid, mobile
  // favorites/marquee), where the card is already scoped to one known
  // organizer and the line would be redundant.
  readonly organizerName = input<string | null>(null);
  /** e.g. "5 contre 5", "Elite". */
  readonly format = input<string | null>(null);
  /** Category names ("U11", "Senior"), shown first among the chips. */
  readonly categories = input<readonly string[]>([]);
  /** Pre-registration band, e.g. "Inscriptions ouvertes (10/12)"; null hides it. */
  readonly registrationLabel = input<string | null>(null);
  /** The registration band reads "Complet (16/16)", in red. */
  readonly registrationFull = input<boolean>(false);
  /** e.g. "40 €". */
  readonly priceLabel = input<string | null>(null);
  // Small tag in the bottom-right corner (e.g. "Inscriptions ouvertes" in a
  // list mixing every tournament): flags the card without changing its size,
  // unlike the full-width registration band above.
  readonly tag = input<string | null>(null);

  private readonly appLabel = inject(DESIGN_SYSTEM_LABEL, { optional: true });

  /** À venir / En cours / Passé, from the dates against today (local day). */
  protected readonly timing = computed<'upcoming' | 'ongoing' | 'past' | null>(() => {
    const start = this.startDate()?.slice(0, 10);
    if (!start) {
      return null;
    }
    const end = this.endDate()?.slice(0, 10) || start;
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
      now.getDate(),
    ).padStart(2, '0')}`;
    if (today < start) {
      return 'upcoming';
    }
    return today > end ? 'past' : 'ongoing';
  });

  protected readonly timingLabel = computed(() => {
    const timing = this.timing();
    if (!timing) {
      return null;
    }
    const fallback = { upcoming: 'À venir', ongoing: 'En cours', past: 'Passé' }[timing];
    return this.appLabel?.(timing) ?? fallback;
  });

  protected readonly locationLabel = computed(() =>
    this.isOnline() ? 'En ligne' : this.location(),
  );

  protected readonly dateRangeLabel = computed(() => {
    const start = this.startDate();
    if (!start) {
      return null;
    }
    const end = this.endDate();
    const startLabel = this.formatDate(start);
    if (!end || end === start) {
      return startLabel;
    }
    return `${startLabel} – ${this.formatDate(end)}`;
  });

  private formatDate(value: string): string {
    return new Date(value).toLocaleDateString('fr-FR', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  }
}
