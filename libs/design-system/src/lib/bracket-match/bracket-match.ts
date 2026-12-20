import { ChangeDetectionStrategy, Component, computed, input, inject } from '@angular/core';
import { DESIGN_SYSTEM_LABEL } from 'design-tokens';
import { Badge } from '../badge/badge';

export interface BracketMatchTeam {
  name: string;
}

/**
 * Compact team-vs-team card sized for a bracket tree column rather than a
 * full-width list (see `ap-match-card`) -- deliberately left out of the
 * design-system foundation until a screen needed it (feat/015's public
 * knockout bracket).
 */
@Component({
  selector: 'ap-bracket-match',
  imports: [Badge],
  templateUrl: './bracket-match.html',
  styleUrl: './bracket-match.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BracketMatch {
  private readonly appLabel = inject(DESIGN_SYSTEM_LABEL, { optional: true });
  protected readonly forfeitLabel = computed(() => this.appLabel?.('forfeit') ?? 'Forfait');

  readonly homeTeam = input.required<BracketMatchTeam>();
  readonly awayTeam = input.required<BracketMatchTeam>();
  readonly homeScore = input<number>();
  readonly awayScore = input<number>();
  // Penalty shootout after a draw: shown small before the score, and it
  // decides the winner (same as ap-match-card).
  readonly homePenalty = input<number | null>(null);
  readonly awayPenalty = input<number | null>(null);
  readonly forfeitedTeamName = input<string>();

  protected readonly hasScore = computed(
    () => this.homeScore() !== undefined && this.awayScore() !== undefined,
  );

  protected readonly hasPenalties = computed(
    () =>
      this.hasScore() &&
      this.homeScore() === this.awayScore() &&
      this.homePenalty() != null &&
      this.awayPenalty() != null,
  );

  // > 0 home won, < 0 away won, 0 no winner (yet).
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
