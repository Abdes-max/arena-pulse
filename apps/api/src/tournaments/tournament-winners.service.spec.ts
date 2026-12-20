import { TournamentWinnersService } from './tournament-winners.service';

describe('TournamentWinnersService', () => {
  const score = (home: number, away: number, pens?: [number, number]) => ({
    homeScore: home,
    awayScore: away,
    homePenaltyScore: pens?.[0] ?? null,
    awayPenaltyScore: pens?.[1] ?? null,
    isValidated: true,
  });

  function service(
    tournament: unknown,
    finals: unknown[],
    standings?: unknown,
  ) {
    const prisma = {
      tournament: { findMany: jest.fn().mockResolvedValue([tournament]) },
      match: { findMany: jest.fn().mockResolvedValue(finals) },
      team: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ name: 'Lions', logoUrl: '/l.png' }),
      },
    };
    const standingsService = {
      getStandings: jest.fn().mockResolvedValue(standings),
    };
    return new TournamentWinnersService(
      prisma as never,
      standingsService as never,
    );
  }

  const knockout = (id: string, divisionId: string | null = null) => ({
    type: 'KNOCKOUT',
    divisionId,
    knockoutBracket: { id, size: 4 },
    groups: [],
  });
  const final = (bracketId: string, s: ReturnType<typeof score>) => ({
    knockoutBracketId: bracketId,
    round: 2,
    homeTeamId: 'h',
    awayTeamId: 'a',
    forfeitedTeamId: null,
    status: 'COMPLETED',
    homeTeam: { name: 'Requins', logoUrl: '/r.png' },
    awayTeam: { name: 'Ours', logoUrl: null },
    score: s,
  });

  it('crowns the main bracket final winner (shoot-out included), not the consolante', async () => {
    const winners = await service(
      {
        id: 't',
        organizationId: 'o',
        categories: [{ phases: [knockout('main'), knockout('conso')] }],
      },
      [final('main', score(1, 1, [3, 4])), final('conso', score(2, 0))],
    ).winnersFor(['t']);
    expect(winners.get('t')).toEqual([{ teamName: 'Ours', logoUrl: null }]);
  });

  it('nothing until the final is played', async () => {
    const winners = await service(
      {
        id: 't',
        organizationId: 'o',
        categories: [{ phases: [knockout('main')] }],
      },
      [{ ...final('main', score(0, 0)), status: 'SCHEDULED', score: null }],
    ).winnersFor(['t']);
    expect(winners.get('t')).toBeUndefined();
  });

  it('one winner per division', async () => {
    const winners = await service(
      {
        id: 't',
        organizationId: 'o',
        categories: [
          { phases: [knockout('elite', 'd1'), knockout('espoir', 'd2')] },
        ],
      },
      [final('elite', score(2, 1)), final('espoir', score(0, 3))],
    ).winnersFor(['t']);
    expect(winners.get('t')?.map((w) => w.teamName)).toEqual([
      'Requins',
      'Ours',
    ]);
  });

  it('a single pool: its first once complete', async () => {
    const pool = {
      type: 'GROUP_STAGE',
      divisionId: null,
      knockoutBracket: null,
      groups: [{ id: 'g' }],
    };
    const done = await service(
      { id: 't', organizationId: 'o', categories: [{ phases: [pool] }] },
      [],
      {
        rows: [{ position: 1, teamId: 'x' }],
        isComplete: true,
        unresolvedTies: [],
      },
    ).winnersFor(['t']);
    expect(done.get('t')).toEqual([{ teamName: 'Lions', logoUrl: '/l.png' }]);

    const running = await service(
      { id: 't', organizationId: 'o', categories: [{ phases: [pool] }] },
      [],
      {
        rows: [{ position: 1, teamId: 'x' }],
        isComplete: false,
        unresolvedTies: [],
      },
    ).winnersFor(['t']);
    expect(running.get('t')).toBeUndefined();
  });
});
