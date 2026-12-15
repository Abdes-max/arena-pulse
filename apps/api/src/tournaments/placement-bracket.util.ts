// Placement ("classement") sub-brackets of a knockout bracket. The main
// bracket decides places 1..size; every team knocked out of it keeps playing
// in a smaller sub-bracket for the places it can still reach, so each team
// finishes on an exact place. A sub-bracket is identified by `base`, the best
// place it decides (1 = the main bracket, 3 = the 3rd-place match, 5 = places
// 5-8...): Match.placementBase. Mirrored in libs/shared-models/src/lib/
// placement-bracket.util.ts for display -- keep in sync.
import { ordinal, roundLabel } from './ordinal.util';

export interface PlacementSubBracket {
  /** Best place decided here (1 = main bracket). */
  base: number;
  /** Teams entering it (a power of 2, >= 2). */
  size: number;
  /** Global bracket round of its first matches. */
  startRound: number;
}

/**
 * Every sub-bracket a bracket of `bracketSize` plays, main bracket first:
 * `full` = every place decided, otherwise only the 3rd-place match when
 * `hasRankingMatch` (the historical behaviour).
 */
export function placementSubBrackets(
  bracketSize: number,
  options: { hasRankingMatch: boolean; fullPlacement: boolean },
): PlacementSubBracket[] {
  const result: PlacementSubBracket[] = [];
  const visit = (base: number, size: number, startRound: number) => {
    result.push({ base, size, startRound });
    if (!options.fullPlacement) {
      return;
    }
    // Losers of this sub-bracket's local round k drop into the sub-bracket
    // for the places right below the ones its survivors still play for.
    for (let k = 0; 2 ** (k + 1) <= size / 2; k++) {
      const losers = size / 2 ** (k + 1);
      visit(base + losers, losers, startRound + k + 1);
    }
  };
  visit(1, bracketSize, 1);
  if (!options.fullPlacement && options.hasRankingMatch && bracketSize >= 4) {
    result.push({ base: 3, size: 2, startRound: Math.log2(bracketSize) });
  }
  return result.sort((a, b) => a.base - b.base);
}

/** Matches of `sub` in global round `round` (0 when it doesn't play then). */
export function subBracketMatchCount(
  sub: PlacementSubBracket,
  round: number,
): number {
  const k = round - sub.startRound;
  if (k < 0) {
    return 0;
  }
  const count = sub.size / 2 ** (k + 1);
  return count >= 1 ? count : 0;
}

/**
 * Where a match's teams go next: the winner stays in its sub-bracket, the
 * loser drops to the sub-bracket below -- both at `slot / 2` of the next
 * round, home when `slot` is even. Null when that sub-bracket isn't played.
 */
export function placementTargets(
  subBrackets: PlacementSubBracket[],
  base: number,
  round: number,
): { winnerBase: number | null; loserBase: number | null } {
  const sub = subBrackets.find((candidate) => candidate.base === base);
  if (!sub) {
    return { winnerBase: null, loserBase: null };
  }
  const matches = subBracketMatchCount(sub, round);
  if (matches <= 1) {
    // This sub-bracket's final: the winner is placed, so is the loser.
    return { winnerBase: null, loserBase: null };
  }
  const loserBase = base + matches;
  return {
    winnerBase: base,
    loserBase: subBrackets.some((candidate) => candidate.base === loserBase)
      ? loserBase
      : null,
  };
}

/** "Places 5-8" -- the range a sub-bracket decides. */
export function placesRangeLabel(sub: PlacementSubBracket): string {
  return `places ${sub.base}-${sub.base + sub.size - 1}`;
}

/**
 * French name of one of `sub`'s matches in `round`, for placeholder labels:
 * "Quart de finale" in the main bracket, "Match pour la 5e place" for a
 * placement final, "Demi-finale places 5-8" otherwise.
 */
export function placementMatchLabel(
  sub: PlacementSubBracket,
  round: number,
): string {
  const matches = subBracketMatchCount(sub, round);
  const fromEnd = Math.log2(Math.max(matches, 1));
  if (sub.base === 1) {
    return roundLabel(fromEnd);
  }
  if (matches === 1) {
    return `Match pour la ${ordinal(sub.base)} place`;
  }
  return `${roundLabel(fromEnd)} ${placesRangeLabel(sub)}`;
}
