import {
  placementMatchLabel,
  placementSubBrackets,
  placementTargets,
  subBracketMatchCount,
} from './placement-bracket.util';

describe('placement-bracket.util', () => {
  it('only plays the main bracket without a ranking match', () => {
    expect(
      placementSubBrackets(8, { hasRankingMatch: false, fullPlacement: false }),
    ).toEqual([{ base: 1, size: 8, startRound: 1 }]);
  });

  it('adds the 3rd-place match on the final round with a ranking match', () => {
    expect(
      placementSubBrackets(8, { hasRankingMatch: true, fullPlacement: false }),
    ).toEqual([
      { base: 1, size: 8, startRound: 1 },
      { base: 3, size: 2, startRound: 3 },
    ]);
  });

  it('decides every place of an 8-team bracket in 12 matches', () => {
    const subs = placementSubBrackets(8, {
      hasRankingMatch: false,
      fullPlacement: true,
    });
    expect(subs).toEqual([
      { base: 1, size: 8, startRound: 1 },
      { base: 3, size: 2, startRound: 3 },
      { base: 5, size: 4, startRound: 2 },
      { base: 7, size: 2, startRound: 3 },
    ]);
    const perRound = [1, 2, 3].map((round) =>
      subs.reduce((sum, sub) => sum + subBracketMatchCount(sub, round), 0),
    );
    expect(perRound).toEqual([4, 4, 4]);
  });

  it('gives every team of a 16-team bracket its own final match', () => {
    const subs = placementSubBrackets(16, {
      hasRankingMatch: false,
      fullPlacement: true,
    });
    expect(subs.map((sub) => sub.base)).toEqual([1, 3, 5, 7, 9, 11, 13, 15]);
    expect(subs.every((sub) => subBracketMatchCount(sub, 4) === 1)).toBe(true);
  });

  it('sends winners up and losers to the places right below', () => {
    const subs = placementSubBrackets(8, {
      hasRankingMatch: false,
      fullPlacement: true,
    });
    expect(placementTargets(subs, 1, 1)).toEqual({
      winnerBase: 1,
      loserBase: 5,
    });
    expect(placementTargets(subs, 1, 2)).toEqual({
      winnerBase: 1,
      loserBase: 3,
    });
    expect(placementTargets(subs, 5, 2)).toEqual({
      winnerBase: 5,
      loserBase: 7,
    });
    expect(placementTargets(subs, 5, 3)).toEqual({
      winnerBase: null,
      loserBase: null,
    });
  });

  it('drops quarterfinal losers nowhere when only the 3rd place is played', () => {
    const subs = placementSubBrackets(8, {
      hasRankingMatch: true,
      fullPlacement: false,
    });
    expect(placementTargets(subs, 1, 1)).toEqual({
      winnerBase: 1,
      loserBase: null,
    });
  });

  it('names placement matches', () => {
    const subs = placementSubBrackets(8, {
      hasRankingMatch: false,
      fullPlacement: true,
    });
    const sub = (base: number) => subs.find((s) => s.base === base)!;
    expect(placementMatchLabel(sub(1), 1)).toBe('Quart de finale');
    expect(placementMatchLabel(sub(5), 2)).toBe('Demi-finale places 5-8');
    expect(placementMatchLabel(sub(5), 3)).toBe('Match pour la 5e place');
    expect(placementMatchLabel(sub(3), 3)).toBe('Match pour la 3e place');
  });
});
