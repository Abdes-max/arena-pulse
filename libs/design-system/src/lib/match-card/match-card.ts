import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { DESIGN_SYSTEM_LABEL } from 'design-tokens';
import { Badge, BadgeStatus } from '../badge/badge';

export type MatchCardVariant = 'featured' | 'live' | 'upcoming' | 'result' | 'compact';

export interface MatchCardTeam {
  name: string;
  // Already resolved to a fetchable URL by the caller (shared-models'
  // resolveAssetUrl) -- this component doesn't know the app's own apiUrl.
  logoUrl?: string | null;
}

/**
 * Renders one match, but never the same way twice: the reference audit
 * flagged a single generic card reused for every context (poule, quart de
 * finale, finale) as a weakness (docs/product/opportunities.md). Arena
 * Pulse instead ships distinct treatments per variant (docs/design/
 * component-inventory.md) -- `bracket-match`, `team-match-card` and
 * `match-summary` are deliberately out of scope for this foundation PR and
 * will be added alongside the screens that need them (feat/015 and later).
 */
@Component({
  selector: 'ap-match-card',
  imports: [Badge],
  templateUrl: './match-card.html',
  styleUrl: './match-card.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '[attr.data-variant]': 'variant()',
    '[attr.data-highlight-winner]': 'highlightWinnerAttr()',
    '[attr.data-outlined]': 'outlined() ? "" : null',
  },
})
export class MatchCard {
  readonly variant = input<MatchCardVariant>('compact');
  readonly homeTeam = input.required<MatchCardTeam>();
  readonly awayTeam = input.required<MatchCardTeam>();
  readonly homeScore = input<number>();
  readonly awayScore = input<number>();
  // Penalty shootout after a draw: shown small after the score, and it
  // decides which side reads as the winner.
  readonly homePenalty = input<number | null>(null);
  readonly awayPenalty = input<number | null>(null);
  // Sets sports: the detail of each set in play order. homeScore/awayScore
  // are then the sets won, shown at the end of the row, with each side's
  // games per set just before them ("6 4 10  2").
  readonly sets = input<{ home: number; away: number }[] | null>(null);
  readonly kickoff = input<string>();
  readonly venue = input<string>();
  readonly competitionLabel = input<string>();
  readonly forfeitedTeamName = input<string>();
  // Off by default -- opt-in per screen (the bracket round-pager wants the
  // winning row picked out; a dense schedule/calendar list of many cards
  // would look noisy with a tinted row on every completed match).
  readonly highlightWinner = input<boolean>(false);
  // The featured card's colored outline without its larger size (public
  // home's next matches: same size as the Matchs tab, the next ones outlined).
  readonly outlined = input<boolean>(false);

  private readonly appLabel = inject(DESIGN_SYSTEM_LABEL, { optional: true });
  protected readonly forfeitLabel = computed(() => this.appLabel?.('forfeit') ?? 'Forfait');

  // '' (not just true) so the attribute reflects HTML's own boolean-attribute
  // convention (present with an empty value, absent otherwise) -- attr.
  // host bindings remove the attribute for null/undefined/false, but a bare
  // `true` would stringify to the literal text "true", not an empty value.
  protected readonly highlightWinnerAttr = computed(() => (this.highlightWinner() ? '' : null));

  protected readonly homeSets = computed(() => (this.sets() ?? []).map((set) => set.home));
  protected readonly awaySets = computed(() => (this.sets() ?? []).map((set) => set.away));

  protected readonly hasScore = computed(
    () => this.homeScore() !== undefined && this.awayScore() !== undefined,
  );

  // One status badge, always shown, at the end of the meta row (pushed to
  // its right edge via margin-left: auto -- normal flow, not
  // position:absolute, so it can never overlap the score below it
  // regardless of how tall the badge actually renders).
  protected readonly statusBadge = computed<BadgeStatus>(() => {
    if (this.variant() === 'live') {
      return 'live';
    }
    return this.hasScore() ? 'finished' : 'upcoming';
  });

  protected readonly hasPenalties = computed(
    () =>
      this.hasScore() &&
      this.homeScore() === this.awayScore() &&
      this.homePenalty() != null &&
      this.awayPenalty() != null,
  );

  // > 0 home won, < 0 away won, 0 no winner (yet). A draw goes to the
  // penalty shootout when there is one.
  private readonly outcome = computed(() => {
    const home = this.homeScore();
    const away = this.awayScore();
    if (home === undefined || away === undefined) {
      return 0;
    }
    if (home !== away) {
      return home - away;
    }
    return this.hasPenalties() ? (this.homePenalty() ?? 0) - (this.awayPenalty() ?? 0) : 0;
  });

  protected readonly homeIsWinner = computed(() => this.outcome() > 0);

  protected readonly awayIsWinner = computed(() => this.outcome() < 0);
}
