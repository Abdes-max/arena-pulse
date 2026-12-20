import { tournamentTiming } from './tournament-timing';

describe('tournamentTiming', () => {
  const now = new Date(2026, 11, 20, 15, 0);

  it('is upcoming before the start day, ongoing during, past after the end day', () => {
    expect(tournamentTiming('2026-12-27T00:00:00.000Z', null, null, now)).toBe('upcoming');
    expect(
      tournamentTiming('2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z', null, now),
    ).toBe('ongoing');
    expect(
      tournamentTiming('2026-12-19T00:00:00.000Z', '2026-12-21T00:00:00.000Z', null, now),
    ).toBe('ongoing');
    expect(
      tournamentTiming('2026-12-19T00:00:00.000Z', '2026-12-19T00:00:00.000Z', null, now),
    ).toBe('past');
  });

  it('without an end date, ends with the last scheduled match (then the start day)', () => {
    const lastMatch = new Date(2026, 11, 19, 17, 0).toISOString();
    expect(tournamentTiming('2026-12-19T00:00:00.000Z', null, lastMatch, now)).toBe('past');
    expect(tournamentTiming('2026-12-20T00:00:00.000Z', null, null, now)).toBe('ongoing');
    expect(tournamentTiming('2026-12-19T00:00:00.000Z', null, null, now)).toBe('past');
  });

  it('is null without any date', () => {
    expect(tournamentTiming(null, null, null, now)).toBeNull();
  });
});
