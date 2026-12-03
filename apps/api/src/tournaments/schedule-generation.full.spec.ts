import { ConflictException } from '@nestjs/common';
import { CompetitionPhaseType } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { BracketsService } from './brackets.service';
import { PhasesService } from './phases.service';
import { ScheduleGenerationService } from './schedule-generation.service';
import { timeRangesOverlap } from './time-overlap.util';
import { TournamentsService } from './tournaments.service';

// The whole-tournament calendar (generateAll): pools of every category and
// division alternated wave by wave, then knockout stages after a break.

type Slot = { id: string; fieldId: string; startTime: Date; endTime: Date };
type CreatedMatch = {
  id: string;
  groupId: string;
  homeTeamId: string;
  awayTeamId: string;
  timeSlotId: string;
};

const START = '2026-12-05T09:00:00.000Z';
const FIELDS = ['f1', 'f2', 'f3', 'f4'];
const hhmm = (date: Date) => date.toISOString().slice(11, 16);

/** A pool phase whose groups hold `poolSizes` teams each (ids prefixed). */
function poolPhase(
  categoryId: string,
  prefix: string,
  poolSizes: number[],
  options: {
    categoryPosition: number;
    division?: { id: string; position: number };
    matchDurationMinutes?: number;
    breakDurationMinutes?: number;
  },
) {
  return {
    id: `${prefix}-pools`,
    categoryId,
    divisionId: options.division?.id ?? null,
    division: options.division ?? null,
    category: { id: categoryId, position: options.categoryPosition },
    type: CompetitionPhaseType.GROUP_STAGE,
    isSeedPhase: false,
    doubleRoundRobin: false,
    position: 0,
    matchDurationMinutes: options.matchDurationMinutes ?? 12,
    breakDurationMinutes: options.breakDurationMinutes ?? 3,
    refereesPerMatch: 1,
    knockoutBracket: null,
    groups: poolSizes.map((size, g) => ({
      id: `${prefix}-g${g}`,
      teams: Array.from({ length: size }, (_, t) => ({
        id: `${prefix}-g${g}-t${t}`,
      })),
    })),
  };
}

function knockoutPhase(
  categoryId: string,
  prefix: string,
  options: {
    categoryPosition: number;
    division?: { id: string; position: number };
  },
) {
  return {
    id: `${prefix}-ko`,
    categoryId,
    divisionId: options.division?.id ?? null,
    division: options.division ?? null,
    category: { id: categoryId, position: options.categoryPosition },
    type: CompetitionPhaseType.KNOCKOUT,
    isSeedPhase: false,
    doubleRoundRobin: false,
    position: 1,
    matchDurationMinutes: 12,
    breakDurationMinutes: 3,
    refereesPerMatch: 1,
    knockoutBracket: { id: `${prefix}-bracket`, size: 4 },
    groups: [],
  };
}

function setup(
  phases: unknown[],
  existingMatches: unknown[] = [],
  busy: Slot[] = [],
) {
  const slots: Slot[] = [];
  const matches: CreatedMatch[] = [];
  const prisma = {
    field: {
      findMany: jest
        .fn()
        .mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
          Promise.resolve(
            where.id.in.map((id) => ({
              id,
              venueId: 'v1',
              position: 0,
              name: id,
            })),
          ),
        ),
    },
    referee: { findMany: jest.fn().mockResolvedValue([]) },
    team: { findMany: jest.fn().mockResolvedValue([]) },
    category: {
      count: jest
        .fn()
        .mockImplementation(({ where }: { where: { id: { in: string[] } } }) =>
          Promise.resolve(
            where.id.in.filter((id) =>
              phases.some(
                (phase) =>
                  (phase as { category: { id: string } }).category.id === id,
              ),
            ).length,
          ),
        ),
    },
    competitionPhase: {
      findMany: jest.fn().mockResolvedValue(phases),
      updateMany: jest.fn(),
    },
    match: {
      findMany: jest.fn().mockResolvedValue(existingMatches),
      deleteMany: jest.fn(),
      create: jest
        .fn()
        .mockImplementation(({ data }: { data: CreatedMatch }) => {
          const match = { ...data, id: `m${matches.length + 1}` };
          matches.push(match);
          return match;
        }),
    },
    timeSlot: {
      findMany: jest.fn().mockResolvedValue(
        busy.map(({ fieldId, startTime, endTime }) => ({
          fieldId,
          startTime,
          endTime,
        })),
      ),
      deleteMany: jest.fn(),
      create: jest
        .fn()
        .mockImplementation(({ data }: { data: Omit<Slot, 'id'> }) => {
          const slot = { ...data, id: `s${slots.length + 1}` };
          slots.push(slot);
          return slot;
        }),
    },
    matchOfficial: { create: jest.fn(), deleteMany: jest.fn() },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation((fn: (tx: unknown) => unknown) =>
    fn(prisma),
  );

  // Knockout brackets: one 4-team bracket per knockout phase -> 2 semis then
  // a final, as BracketsService would plan them.
  const knockoutCreated: {
    bracketId: string;
    fieldId: string | null;
    start: Date | null;
  }[] = [];
  const bracketsService = {
    planKnockout: jest
      .fn()
      .mockImplementation((_o, _t, brackets: { id: string }[]) =>
        Promise.resolve(
          brackets.map((bracket) => ({
            bracket,
            slots: [1, 2, 3, 4].map((n) => ({
              teamId: `${bracket.id}-q${n}`,
              label: `q${n}`,
            })),
          })),
        ),
      ),
    knockoutWaves: jest.fn().mockImplementation(
      (
        plans: {
          bracket: { id: string };
          slots: { teamId: string | null }[];
        }[],
      ) =>
        plans.flatMap((plan) => [
          {
            items: [
              {
                bracket: plan.bracket,
                slotDef: { round: 1, teamId: plan.slots[0].teamId },
              },
              { bracket: plan.bracket, slotDef: { round: 1 } },
            ],
            matchMinutes: 12,
            breakMinutes: 3,
          },
          {
            items: [{ bracket: plan.bracket, slotDef: { round: 2 } }],
            matchMinutes: 12,
            breakMinutes: 3,
          },
        ]),
    ),
    createPlannedMatches: jest.fn().mockImplementation(
      (
        _tx,
        entries: {
          item: { bracket: { id: string } };
          fieldId: string;
          start: Date;
          end: Date;
        }[],
      ) => {
        for (const entry of entries) {
          knockoutCreated.push({
            bracketId: entry.item.bracket.id,
            fieldId: entry.fieldId,
            start: entry.start,
          });
          slots.push({
            id: `ko${slots.length + 1}`,
            fieldId: entry.fieldId,
            startTime: entry.start,
            endTime: entry.end,
          });
        }
        return Promise.resolve([]);
      },
    ),
  };

  const service = new ScheduleGenerationService(
    prisma as unknown as PrismaService,
    {
      assertTournamentIsEditable: jest
        .fn()
        .mockResolvedValue({ id: 't1', teamsCanReferee: false }),
    } as unknown as TournamentsService,
    {} as PhasesService,
    bracketsService as unknown as BracketsService,
  );
  return { service, prisma, slots, matches, bracketsService, knockoutCreated };
}

/** The knockout plans handed to knockoutWaves(), every call together. */
function plannedBrackets(mock: jest.Mock) {
  return (mock.mock.calls as [{ slots: { teamId: string | null }[] }[]][])
    .map(([plans]) => plans)
    .flat();
}

/** Every created slot (pools and knockouts) is free of overlap per field. */
function expectNoFieldOverlap(slots: Slot[]) {
  for (const [i, a] of slots.entries()) {
    for (const b of slots.slice(i + 1)) {
      if (a.fieldId === b.fieldId) {
        expect(
          timeRangesOverlap(a.startTime, a.endTime, b.startTime, b.endTime),
        ).toBe(false);
      }
    }
  }
}

/** Category prefix of the pool matches played at each start time, in order. */
function categoriesByStart(slots: Slot[], matches: CreatedMatch[]) {
  const bySlot = new Map(matches.map((match) => [match.timeSlotId, match]));
  const byStart = new Map<string, Set<string>>();
  for (const slot of [...slots].sort(
    (a, b) => a.startTime.getTime() - b.startTime.getTime(),
  )) {
    const match = bySlot.get(slot.id);
    if (!match) continue;
    const set = byStart.get(hhmm(slot.startTime)) ?? new Set<string>();
    set.add(match.homeTeamId.split('-')[0]);
    byStart.set(hhmm(slot.startTime), set);
  }
  return [...byStart.entries()].map(([time, set]) => [
    time,
    [...set].join('+'),
  ]);
}

/** No team plays twice in the same wave. */
function expectNoTeamTwiceAtOnce(slots: Slot[], matches: CreatedMatch[]) {
  const bySlot = new Map(slots.map((slot) => [slot.id, slot]));
  const teamsByStart = new Map<number, string[]>();
  for (const match of matches) {
    const start = bySlot.get(match.timeSlotId)!.startTime.getTime();
    const teams = teamsByStart.get(start) ?? [];
    teams.push(match.homeTeamId, match.awayTeamId);
    teamsByStart.set(start, teams);
  }
  for (const teams of teamsByStart.values()) {
    expect(new Set(teams).size).toBe(teams.length);
  }
}

describe('ScheduleGenerationService.generateAll', () => {
  const u11 = () =>
    poolPhase('cat-u11', 'u11', [4, 4], { categoryPosition: 0 });
  const u10 = () =>
    poolPhase('cat-u10', 'u10', [4, 4], {
      categoryPosition: 1,
      matchDurationMinutes: 10,
      breakDurationMinutes: 5,
    });

  it('alternates two categories wave by wave on every field', async () => {
    const { service, slots, matches } = setup([u11(), u10()]);

    const result = await service.generateAll('o1', 't1', {
      fieldIds: FIELDS,
      startDateTime: START,
    });

    expect(result.poolMatches).toBe(24);
    expect(categoriesByStart(slots, matches)).toEqual([
      ['09:00', 'u11'],
      ['09:15', 'u10'],
      ['09:30', 'u11'],
      ['09:45', 'u10'],
      ['10:00', 'u11'],
      ['10:15', 'u10'],
    ]);
    expectNoFieldOverlap(slots);
    expectNoTeamTwiceAtOnce(slots, matches);
  });

  it('turns each team around the fields when balanceFields is on', async () => {
    // ES Milloise U8: two levels, two pools of 5 each, 4 fields.
    const level = (id: string, position: number) =>
      poolPhase('cat-u8', `u8${id}`, [5, 5], {
        categoryPosition: 0,
        division: { id: `div-${id}`, position },
      });
    const fieldsByTeam = async (balanceFields: boolean) => {
      const { service, slots, matches } = setup([
        level('n1', 0),
        level('n2', 1),
      ]);
      await service.generateAll('o1', 't1', {
        fieldIds: FIELDS,
        startDateTime: START,
        balanceFields,
      });
      const fieldBySlot = new Map(slots.map((slot) => [slot.id, slot.fieldId]));
      const byTeam = new Map<string, Map<string, number>>();
      for (const match of matches) {
        const fieldId = fieldBySlot.get(match.timeSlotId)!;
        for (const team of [match.homeTeamId, match.awayTeamId]) {
          const counts = byTeam.get(team) ?? new Map<string, number>();
          counts.set(fieldId, (counts.get(fieldId) ?? 0) + 1);
          byTeam.set(team, counts);
        }
      }
      return [...byTeam.values()];
    };

    const plain = await fieldsByTeam(false);
    expect(Math.max(...plain.flatMap((counts) => [...counts.values()]))).toBe(
      4,
    );

    const balanced = await fieldsByTeam(true);
    expect(
      Math.max(...balanced.flatMap((counts) => [...counts.values()])),
    ).toBeLessThanOrEqual(2);
    expect(
      balanced.filter((counts) => counts.size === 4).length,
    ).toBeGreaterThanOrEqual(16);
  });

  it('plays categories one after the other without alternation', async () => {
    const { service, slots, matches } = setup([u11(), u10()]);

    await service.generateAll('o1', 't1', {
      fieldIds: FIELDS,
      startDateTime: START,
      alternate: false,
    });

    expect(categoriesByStart(slots, matches).map(([, cat]) => cat)).toEqual([
      'u11',
      'u11',
      'u11',
      'u10',
      'u10',
      'u10',
    ]);
    expectNoFieldOverlap(slots);
  });

  it('alternates divisions of a category when they play separately', async () => {
    const elite = { id: 'div-elite', position: 0 };
    const promo = { id: 'div-promo', position: 1 };
    const { service, slots, matches } = setup([
      poolPhase('cat-u11', 'elite', [4], {
        categoryPosition: 0,
        division: elite,
      }),
      poolPhase('cat-u11', 'promo', [4], {
        categoryPosition: 0,
        division: promo,
      }),
    ]);

    await service.generateAll('o1', 't1', {
      fieldIds: ['f1', 'f2'],
      startDateTime: START,
    });

    expect(categoriesByStart(slots, matches).map(([, cat]) => cat)).toEqual([
      'elite',
      'promo',
      'elite',
      'promo',
      'elite',
      'promo',
    ]);
    expectNoFieldOverlap(slots);
    expectNoTeamTwiceAtOnce(slots, matches);
  });

  it('schedules the knockout stages after every pool, plus the break, alternated', async () => {
    const { service, slots, knockoutCreated, bracketsService } = setup([
      u11(),
      knockoutPhase('cat-u11', 'u11', { categoryPosition: 0 }),
      u10(),
      knockoutPhase('cat-u10', 'u10', { categoryPosition: 1 }),
    ]);

    const result = await service.generateAll('o1', 't1', {
      fieldIds: FIELDS,
      startDateTime: START,
      breakBetweenPhasesMinutes: 20,
    });

    // Pools end at 10:25 (last U10 wave 10:15 + 10 min) -> knockouts at 10:45.
    expect(hhmm(result.knockoutStartTime)).toBe('10:45');
    expect(knockoutCreated.map((k) => [k.bracketId, hhmm(k.start!)])).toEqual([
      ['u11-bracket', '10:45'],
      ['u11-bracket', '10:45'],
      ['u10-bracket', '11:00'],
      ['u10-bracket', '11:00'],
      ['u11-bracket', '11:15'],
      ['u10-bracket', '11:30'],
    ]);
    // Pools restart: qualifiers are placeholders again.
    const plans = plannedBrackets(bracketsService.knockoutWaves);
    expect(
      plans.every((plan) => plan.slots.every((slot) => slot.teamId === null)),
    ).toBe(true);
    expectNoFieldOverlap(slots);
  });

  it('plays a knockout-only category along with the pools of the others', async () => {
    const { service, knockoutCreated, bracketsService } = setup([
      u11(),
      knockoutPhase('cat-u9', 'u9', { categoryPosition: 2 }),
    ]);

    await service.generateAll('o1', 't1', {
      fieldIds: FIELDS,
      startDateTime: START,
    });

    // U9's semis right after the first U11 wave, its teams kept (no pools).
    expect(hhmm(knockoutCreated[0].start!)).toBe('09:15');
    const plans = plannedBrackets(bracketsService.knockoutWaves);
    expect(plans[0].slots[0].teamId).toBe('u9-bracket-q1');
  });

  it('generates a league (one pool, no knockout) on its own', async () => {
    const { service, slots, matches, knockoutCreated } = setup([
      poolPhase('cat-u13', 'u13', [6], { categoryPosition: 0 }),
    ]);

    const result = await service.generateAll('o1', 't1', {
      fieldIds: FIELDS,
      startDateTime: START,
    });

    expect(result.poolMatches).toBe(15);
    expect(result.knockoutMatches).toBe(0);
    expect(knockoutCreated).toHaveLength(0);
    expectNoTeamTwiceAtOnce(slots, matches);
  });

  it('keeps clear of a slot already taken on a field (manual slot)', async () => {
    const busy = [
      {
        id: 'manual',
        fieldId: 'f1',
        startTime: new Date('2026-12-05T09:00:00.000Z'),
        endTime: new Date('2026-12-05T09:40:00.000Z'),
      },
    ];
    const { service, slots } = setup([u11()], [], busy);

    await service.generateAll('o1', 't1', {
      fieldIds: FIELDS,
      startDateTime: START,
    });

    expect(
      hhmm(
        [...slots].sort(
          (a, b) => a.startTime.getTime() - b.startTime.getTime(),
        )[0].startTime,
      ),
    ).toBe('09:43');
    expectNoFieldOverlap([...slots, ...busy]);
  });

  it('asks before replacing an existing calendar, with the counts', async () => {
    const existing = [
      { id: 'old1', timeSlotId: 'os1', status: 'SCHEDULED' },
      { id: 'old2', timeSlotId: 'os2', status: 'COMPLETED' },
    ];
    const { service, prisma } = setup([u11()], existing);

    const error = await service
      .generateAll('o1', 't1', { fieldIds: FIELDS, startDateTime: START })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getResponse()).toMatchObject({
      code: 'SCHEDULE_EXISTS',
      matches: 2,
      played: 1,
    });
    expect(prisma.match.deleteMany).not.toHaveBeenCalled();
  });

  it('replaces the calendar, scores included, once confirmed', async () => {
    const existing = [
      { id: 'old1', timeSlotId: 'os1', status: 'SCHEDULED' },
      { id: 'old2', timeSlotId: 'os2', status: 'COMPLETED' },
    ];
    const { service, prisma, matches } = setup([u11()], existing);

    await service.generateAll('o1', 't1', {
      fieldIds: FIELDS,
      startDateTime: START,
      overwrite: true,
    });

    expect(prisma.match.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['old1', 'old2'] } },
    });
    expect(prisma.timeSlot.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['os1', 'os2'] } },
    });
    expect(prisma.competitionPhase.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['u11-pools'] } },
      data: { scoresValidatedAt: null },
    });
    expect(matches).toHaveLength(12);
  });

  it('saves duration overrides on every phase', async () => {
    const { service, prisma } = setup([u11(), u10()]);

    await service.generateAll('o1', 't1', {
      fieldIds: FIELDS,
      startDateTime: START,
      matchDurationMinutes: 8,
      breakDurationMinutes: 2,
    });

    expect(prisma.competitionPhase.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['u11-pools', 'u10-pools'] } },
      data: { matchDurationMinutes: 8, breakDurationMinutes: 2 },
    });
  });

  it("follows the organizer's order of categories", async () => {
    const { service, slots, matches } = setup([u11(), u10()]);

    await service.generateAll('o1', 't1', {
      fieldIds: FIELDS,
      startDateTime: START,
      competitions: ['cat-u10|', 'cat-u11|'],
    });

    expect(categoriesByStart(slots, matches).map(([, cat]) => cat)).toEqual([
      'u10',
      'u11',
      'u10',
      'u11',
      'u10',
      'u11',
    ]);
  });

  it('generates one category on its own, around the other one’s slots', async () => {
    const u10Busy = [
      {
        id: 'u10-slot',
        fieldId: 'f1',
        startTime: new Date('2026-12-05T09:00:00.000Z'),
        endTime: new Date('2026-12-05T09:30:00.000Z'),
      },
    ];
    const { service, prisma, slots, matches } = setup(
      [u11(), u10()],
      [],
      u10Busy,
    );

    await service.generateAll('o1', 't1', {
      fieldIds: FIELDS,
      startDateTime: START,
      competitions: ['cat-u11|'],
    });

    // Only U11's matches are looked up (and replaced), U10 is left alone.
    expect(prisma.match.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            { group: { phaseId: { in: ['u11-pools'] } } },
            { knockoutBracket: { phaseId: { in: ['u11-pools'] } } },
          ],
        },
      }),
    );
    expect(matches.every((m) => m.homeTeamId.startsWith('u11'))).toBe(true);
    expectNoFieldOverlap([...slots, ...u10Busy]);
  });

  it('refuses an unknown category in the order', async () => {
    const { service } = setup([u11()]);

    await expect(
      service.generateAll('o1', 't1', {
        fieldIds: FIELDS,
        startDateTime: START,
        competitions: ['cat-unknown|'],
      }),
    ).rejects.toThrow('n’existe pas');
  });
});
