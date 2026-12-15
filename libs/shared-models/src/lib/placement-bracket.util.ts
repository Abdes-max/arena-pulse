// Placement ("classement") sub-brackets of a knockout bracket, for display.
// Mirrors apps/api/src/tournaments/placement-bracket.util.ts (the API can't
// import this library) -- keep in sync. A sub-bracket is identified by
// `base`, the best place it decides (Match.placementBase): 1 = the main
// bracket, 3 = the 3rd-place match, 5 = places 5-8...

export interface PlacementSubBracket {
  base: number;
  size: number;
  startRound: number;
}

/** Every sub-bracket of a bracket deciding all places (the shape of one never depends on the mode). */
export function placementSubBrackets(bracketSize: number): PlacementSubBracket[] {
  const result: PlacementSubBracket[] = [];
  const visit = (base: number, size: number, startRound: number) => {
    result.push({ base, size, startRound });
    for (let k = 0; 2 ** (k + 1) <= size / 2; k++) {
      const losers = size / 2 ** (k + 1);
      visit(base + losers, losers, startRound + k + 1);
    }
  };
  visit(1, bracketSize, 1);
  return result.sort((a, b) => a.base - b.base);
}

/** Matches of `sub` in global round `round` (0 when it doesn't play then). */
export function subBracketMatchCount(sub: PlacementSubBracket, round: number): number {
  const k = round - sub.startRound;
  if (k < 0) {
    return 0;
  }
  const count = sub.size / 2 ** (k + 1);
  return count >= 1 ? count : 0;
}

/** The sub-bracket a placement match belongs to (null for an unknown base). */
export function placementSubBracketOf(
  bracketSize: number,
  placementBase: number,
): PlacementSubBracket | null {
  return placementSubBrackets(bracketSize).find((sub) => sub.base === placementBase) ?? null;
}
