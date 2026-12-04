import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { MatchStatus } from '../generated/prisma/client';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp } from './utils/bootstrap-app';
import { resetDatabase } from './utils/reset-database';

// The whole-tournament calendar (POST schedule/generate-all) across every
// tournament format, and the no-overlap guard of the per-category
// generations: whatever the formats mixed in one tournament, a field never
// holds two matches at once and a team never plays two at once.

const START = '2026-12-05T09:00:00.000Z';

async function registerOrganizer(app: INestApplication<App>) {
  const email = 'organizer@example.com';
  const password = 'a-very-strong-password';
  await request(app.getHttpServer())
    .post('/api/v1/auth/register')
    .send({
      email,
      password,
      firstName: 'Ada',
      lastName: 'Lovelace',
      organizationName: 'Ada Tournaments',
    })
    .expect(201);
  await app
    .get(PrismaService)
    .user.update({ where: { email }, data: { emailVerifiedAt: new Date() } });
  const loginRes = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({ email, password })
    .expect(200);
  const { accessToken } = loginRes.body as { accessToken: string };
  const meRes = await request(app.getHttpServer())
    .get('/api/v1/auth/me')
    .set('Authorization', `Bearer ${accessToken}`)
    .expect(200);
  const { organizations } = meRes.body as { organizations: { id: string }[] };
  return { accessToken, organizationId: organizations[0].id };
}

type Auth = (req: request.Test) => request.Test;

interface Setup {
  auth: Auth;
  base: string;
  fieldIds: string[];
}

async function setUpTournament(
  app: INestApplication<App>,
  fieldCount: number,
  options: { divisionsAsSeparateCompetitions?: boolean } = {},
): Promise<Setup> {
  const { accessToken, organizationId } = await registerOrganizer(app);
  const auth: Auth = (req) => req.set('Authorization', `Bearer ${accessToken}`);
  const sportsRes = await auth(
    request(app.getHttpServer()).get('/api/v1/sports'),
  ).expect(200);
  // Football: a team sport scored in goals (the list doesn't say which
  // sports are individual).
  const sportId = (sportsRes.body as { id: string; name: string }[]).find(
    (sport) => sport.name === 'Football',
  )!.id;
  const tournamentsBase = `/api/v1/organizations/${organizationId}/tournaments`;
  const tournamentRes = await auth(
    request(app.getHttpServer()).post(tournamentsBase),
  )
    .send({ name: 'Plateau de Noël', sportId })
    .expect(201);
  const base = `${tournamentsBase}/${(tournamentRes.body as { id: string }).id}`;
  if (options.divisionsAsSeparateCompetitions) {
    await auth(request(app.getHttpServer()).patch(base))
      .send({ divisionsAsSeparateCompetitions: true })
      .expect(200);
  }
  const venueRes = await auth(
    request(app.getHttpServer()).post(`${base}/venues`),
  )
    .send({ name: 'Stade' })
    .expect(201);
  const venueId = (venueRes.body as { id: string }).id;
  const fieldIds: string[] = [];
  for (let i = 1; i <= fieldCount; i++) {
    const fieldRes = await auth(
      request(app.getHttpServer()).post(`${base}/venues/${venueId}/fields`),
    )
      .send({ name: `Terrain ${i}` })
      .expect(201);
    fieldIds.push((fieldRes.body as { id: string }).id);
  }
  return { auth, base, fieldIds };
}

async function addCategory(
  app: INestApplication<App>,
  { auth, base }: Setup,
  name: string,
  teamCount: number,
  preset: Record<string, unknown>,
  divisions: string[] = [],
): Promise<string> {
  const categoryRes = await auth(
    request(app.getHttpServer()).post(`${base}/categories`),
  )
    .send({ name })
    .expect(201);
  const categoryId = (categoryRes.body as { id: string }).id;
  if (divisions.length === 0) {
    for (let i = 1; i <= teamCount; i++) {
      await auth(request(app.getHttpServer()).post(`${base}/teams`))
        .send({ name: `${name} ${i}`, categoryId })
        .expect(201);
    }
    await auth(
      request(app.getHttpServer()).post(
        `${base}/categories/${categoryId}/structure-presets`,
      ),
    )
      .send({ teamCount, ...preset })
      .expect(201);
    return categoryId;
  }
  for (const division of divisions) {
    const divisionRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/categories/${categoryId}/divisions`,
      ),
    )
      .send({ name: division })
      .expect(201);
    const divisionId = (divisionRes.body as { id: string }).id;
    for (let i = 1; i <= teamCount; i++) {
      await auth(request(app.getHttpServer()).post(`${base}/teams`))
        .send({ name: `${name} ${division} ${i}`, categoryId, divisionId })
        .expect(201);
    }
    await auth(
      request(app.getHttpServer()).post(
        `${base}/categories/${categoryId}/structure-presets`,
      ),
    )
      .send({ teamCount, divisionId, ...preset })
      .expect(201);
  }
  return categoryId;
}

interface ScheduledMatch {
  id: string;
  status: MatchStatus;
  homeTeamId: string | null;
  awayTeamId: string | null;
  categoryId: string;
  divisionId: string | null;
  knockout: boolean;
  fieldId: string;
  start: Date;
  end: Date;
}

async function scheduledMatches(
  prisma: PrismaService,
): Promise<ScheduledMatch[]> {
  const matches = await prisma.match.findMany({
    include: {
      timeSlot: true,
      group: { include: { phase: true } },
      knockoutBracket: { include: { phase: true } },
    },
  });
  return matches
    .filter((match) => match.timeSlot)
    .map((match) => {
      const phase = match.group?.phase ?? match.knockoutBracket!.phase;
      return {
        id: match.id,
        status: match.status,
        homeTeamId: match.homeTeamId,
        awayTeamId: match.awayTeamId,
        categoryId: phase.categoryId,
        divisionId: phase.divisionId,
        knockout: match.knockoutBracketId !== null,
        fieldId: match.timeSlot!.fieldId,
        start: match.timeSlot!.startTime,
        end: match.timeSlot!.endTime,
      };
    })
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

const overlap = (a: ScheduledMatch, b: ScheduledMatch) =>
  a.start < b.end && b.start < a.end;

/** No field holds two matches at once, no team plays two at once. */
function expectCoherent(matches: ScheduledMatch[]) {
  for (const [i, a] of matches.entries()) {
    for (const b of matches.slice(i + 1)) {
      if (!overlap(a, b)) continue;
      expect(a.fieldId).not.toBe(b.fieldId);
      const teamsA = [a.homeTeamId, a.awayTeamId].filter(Boolean);
      const teamsB = [b.homeTeamId, b.awayTeamId].filter(Boolean);
      expect(teamsA.some((team) => teamsB.includes(team))).toBe(false);
    }
  }
}

/** Competition (category, or category + division) of each wave, in time order. */
function waveOwners(matches: ScheduledMatch[]): string[] {
  const owners = new Map<number, Set<string>>();
  for (const match of matches.filter((m) => !m.knockout)) {
    const set = owners.get(match.start.getTime()) ?? new Set<string>();
    set.add(`${match.categoryId}|${match.divisionId ?? ''}`);
    owners.set(match.start.getTime(), set);
  }
  return [...owners.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, set]) => [...set].join('+'));
}

describe('Full tournament schedule (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  beforeEach(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetDatabase(prisma);
  });

  afterEach(async () => {
    await resetDatabase(prisma);
    await app.close();
  });

  const generateAll = (setup: Setup, body: Record<string, unknown> = {}) =>
    setup
      .auth(
        request(app.getHttpServer()).post(
          `${setup.base}/schedule/generate-all`,
        ),
      )
      .send({ fieldIds: setup.fieldIds, startDateTime: START, ...body });

  it('pools then knockouts, two categories alternated on 4 fields', async () => {
    const setup = await setUpTournament(app, 4);
    const preset = {
      format: 'POOLS_AND_KNOCKOUT',
      poolCount: 2,
      tiers: [{ name: 'Tableau final', qualifiersPerPool: 2 }],
    };
    const u11 = await addCategory(app, setup, 'U11', 8, preset);
    const u10 = await addCategory(app, setup, 'U10', 8, preset);

    const res = await generateAll(setup, {
      breakBetweenPhasesMinutes: 20,
    }).expect(201);
    const body = res.body as { poolMatches: number; knockoutMatches: number };
    expect(body.poolMatches).toBe(24);
    expect(body.knockoutMatches).toBe(6);

    const matches = await scheduledMatches(prisma);
    expect(matches).toHaveLength(30);
    expectCoherent(matches);
    // Waves alternate: U11, U10, U11, U10...
    const owners = waveOwners(matches);
    owners.forEach((owner, index) =>
      expect(owner).toBe(`${index % 2 === 0 ? u11 : u10}|`),
    );
    // Knockouts start after every pool match, plus the break.
    const lastPoolEnd = Math.max(
      ...matches.filter((m) => !m.knockout).map((m) => m.end.getTime()),
    );
    const firstKnockout = Math.min(
      ...matches.filter((m) => m.knockout).map((m) => m.start.getTime()),
    );
    expect(firstKnockout - lastPoolEnd).toBe(20 * 60_000);
    // Knockout teams are placeholders until the pools are played.
    expect(
      matches.filter((m) => m.knockout).every((m) => m.homeTeamId === null),
    ).toBe(true);
  });

  it("follows the organizer's order of categories", async () => {
    const setup = await setUpTournament(app, 2);
    const preset = { format: 'POOLS_ONLY', poolCount: 1 };
    const u11 = await addCategory(app, setup, 'U11', 4, preset);
    const u10 = await addCategory(app, setup, 'U10', 4, preset);

    await generateAll(setup, { competitions: [`${u10}|`, `${u11}|`] }).expect(
      201,
    );

    const owners = waveOwners(await scheduledMatches(prisma));
    expect(owners[0]).toBe(`${u10}|`);
    expect(owners[1]).toBe(`${u11}|`);
  });

  it('regenerates one category on its own, the others untouched', async () => {
    const setup = await setUpTournament(app, 2);
    const preset = {
      format: 'POOLS_AND_KNOCKOUT',
      poolCount: 1,
      tiers: [{ name: 'Finale', qualifiersPerPool: 2 }],
    };
    const u11 = await addCategory(app, setup, 'U11', 4, preset);
    const u10 = await addCategory(app, setup, 'U10', 4, preset);
    await generateAll(setup).expect(201);
    const u10Before = (await scheduledMatches(prisma))
      .filter((m) => m.categoryId === u10)
      .map((m) => `${m.id}@${m.start.toISOString()}`)
      .sort();

    // Only U11 counts as "existing" for the confirmation.
    const ask = await generateAll(setup, { competitions: [`${u11}|`] }).expect(
      409,
    );
    expect(ask.body).toMatchObject({ matches: 7 });
    await generateAll(setup, {
      competitions: [`${u11}|`],
      overwrite: true,
    }).expect(201);

    const after = await scheduledMatches(prisma);
    expect(
      after
        .filter((m) => m.categoryId === u10)
        .map((m) => `${m.id}@${m.start.toISOString()}`)
        .sort(),
    ).toEqual(u10Before);
    expect(after.filter((m) => m.categoryId === u11)).toHaveLength(7);
    expectCoherent(after);
  });

  it('empties one category (pools and knockouts), then the whole tournament', async () => {
    const setup = await setUpTournament(app, 2);
    const preset = {
      format: 'POOLS_AND_KNOCKOUT',
      poolCount: 1,
      tiers: [{ name: 'Finale', qualifiersPerPool: 2 }],
    };
    const u11 = await addCategory(app, setup, 'U11', 4, preset);
    const u10 = await addCategory(app, setup, 'U10', 4, preset);
    await generateAll(setup).expect(201);
    const reset = (body: Record<string, unknown>) =>
      setup
        .auth(request(app.getHttpServer()).post(`${setup.base}/schedule/reset`))
        .send(body);

    const one = await reset({ competitions: [`${u11}|`] }).expect(200);
    expect((one.body as { removed: number }).removed).toBe(7);
    const left = await scheduledMatches(prisma);
    expect(left).toHaveLength(7);
    expect(left.every((m) => m.categoryId === u10)).toBe(true);

    const all = await reset({}).expect(200);
    expect((all.body as { removed: number }).removed).toBe(7);
    expect(await prisma.match.count()).toBe(0);
    expect(await prisma.timeSlot.count()).toBe(0);
  });

  it('one category after the other when alternation is off', async () => {
    const setup = await setUpTournament(app, 2);
    const preset = { format: 'POOLS_ONLY', poolCount: 1 };
    const u11 = await addCategory(app, setup, 'U11', 4, preset);
    const u10 = await addCategory(app, setup, 'U10', 4, preset);

    await generateAll(setup, { alternate: false }).expect(201);

    const owners = waveOwners(await scheduledMatches(prisma));
    expect(owners).toEqual([
      `${u11}|`,
      `${u11}|`,
      `${u11}|`,
      `${u10}|`,
      `${u10}|`,
      `${u10}|`,
    ]);
  });

  it('several knockout tiers and best-placed qualifiers, with a league and a knockout-only category', async () => {
    const setup = await setUpTournament(app, 4);
    // U13: 4 pools of 4 -> Or (1st-2nd, 8 teams) and Argent (3rd-4th, 8 teams).
    await addCategory(app, setup, 'U13', 16, {
      format: 'POOLS_AND_KNOCKOUT',
      poolCount: 4,
      tiers: [
        { name: 'Or', qualifiersPerPool: 2 },
        { name: 'Argent', qualifiersPerPool: 2, hasRankingMatch: true },
      ],
    });
    // U12: 3 pools of 4 -> 1st-2nd plus the 2 best 3rds (8 teams).
    await addCategory(app, setup, 'U12', 12, {
      format: 'POOLS_AND_KNOCKOUT',
      poolCount: 3,
      tiers: [{ name: 'Tableau final', qualifiersPerPool: 2 }],
      bestOfPosition: { position: 3, bestCount: 2 },
    });
    // U9: league, every team against every other, twice.
    await addCategory(app, setup, 'U9', 5, {
      format: 'POOLS_ONLY',
      poolCount: 1,
      doubleRoundRobin: true,
    });
    // U8: knockout only, 8 teams.
    const u8 = await addCategory(app, setup, 'U8', 8, {
      format: 'KNOCKOUT_ONLY',
    });

    const res = await generateAll(setup).expect(201);
    const body = res.body as { poolMatches: number; knockoutMatches: number };
    // Pools: U13 4×6 + U12 3×6 + U9 2×10 = 62. Knockouts: Or 7 + Argent 8
    // (with 3rd place) + U12 7 = 22, U8's 7 played along with the pools.
    expect(body.poolMatches).toBe(62 + 7);
    expect(body.knockoutMatches).toBe(22);

    const matches = await scheduledMatches(prisma);
    expect(matches).toHaveLength(91);
    expectCoherent(matches);
    // The knockout-only category starts with the pools, with its real teams.
    const u8Matches = matches.filter((m) => m.categoryId === u8);
    expect(u8Matches[0].start.toISOString()).toBe(
      new Date(Date.parse(START) + 3 * 20 * 60_000).toISOString(),
    );
    expect(u8Matches.filter((m) => m.homeTeamId !== null)).toHaveLength(4);
  });

  it('alternates the divisions of a category played as separate competitions', async () => {
    const setup = await setUpTournament(app, 2, {
      divisionsAsSeparateCompetitions: true,
    });
    await addCategory(
      app,
      setup,
      'U11',
      4,
      {
        format: 'POOLS_AND_KNOCKOUT',
        poolCount: 1,
        tiers: [{ name: 'Finale', qualifiersPerPool: 2 }],
      },
      ['Élite', 'Promo'],
    );

    await generateAll(setup).expect(201);

    const matches = await scheduledMatches(prisma);
    expectCoherent(matches);
    const owners = waveOwners(matches);
    expect(new Set(owners).size).toBe(2);
    owners.forEach((owner, index) => {
      if (index > 0) expect(owner).not.toBe(owners[index - 1]);
    });
  });

  it('asks before replacing a calendar, then replaces it, scores included', async () => {
    const setup = await setUpTournament(app, 2);
    await addCategory(app, setup, 'U11', 4, {
      format: 'POOLS_ONLY',
      poolCount: 1,
    });
    await generateAll(setup).expect(201);

    const unplayed = await generateAll(setup).expect(409);
    expect(unplayed.body).toMatchObject({
      code: 'SCHEDULE_EXISTS',
      matches: 6,
      played: 0,
    });

    const [first] = await scheduledMatches(prisma);
    await prisma.match.update({
      where: { id: first.id },
      data: { status: MatchStatus.COMPLETED },
    });
    const played = await generateAll(setup).expect(409);
    expect(played.body).toMatchObject({ matches: 6, played: 1 });

    await generateAll(setup, { overwrite: true }).expect(201);
    const matches = await scheduledMatches(prisma);
    expect(matches).toHaveLength(6);
    expect(matches.every((m) => m.status === MatchStatus.SCHEDULED)).toBe(true);
    expect(
      await prisma.match.findUnique({ where: { id: first.id } }),
    ).toBeNull();
  });

  it('a category generated on its own no longer lands on another one’s matches', async () => {
    const setup = await setUpTournament(app, 2);
    const preset = { format: 'POOLS_ONLY', poolCount: 1 };
    const u11 = await addCategory(app, setup, 'U11', 4, preset);
    const u10 = await addCategory(app, setup, 'U10', 4, preset);
    const phases = await prisma.competitionPhase.findMany({
      where: { categoryId: { in: [u11, u10] } },
    });

    // Both from the same start time on the same fields: the second waits.
    for (const categoryId of [u11, u10]) {
      const phase = phases.find((p) => p.categoryId === categoryId)!;
      await setup
        .auth(
          request(app.getHttpServer()).post(
            `${setup.base}/phases/${phase.id}/generate-schedule`,
          ),
        )
        .send({ fieldIds: setup.fieldIds, startDateTime: START })
        .expect(201);
    }

    const matches = await scheduledMatches(prisma);
    expect(matches).toHaveLength(12);
    expectCoherent(matches);
    const lastU11 = Math.max(
      ...matches
        .filter((m) => m.categoryId === u11)
        .map((m) => m.end.getTime()),
    );
    const firstU10 = Math.min(
      ...matches
        .filter((m) => m.categoryId === u10)
        .map((m) => m.start.getTime()),
    );
    expect(firstU10).toBeGreaterThanOrEqual(lastU11);
  });

  it('a knockout generated on its own keeps clear of the other categories', async () => {
    const setup = await setUpTournament(app, 2);
    const u11 = await addCategory(app, setup, 'U11', 4, {
      format: 'POOLS_AND_KNOCKOUT',
      poolCount: 1,
      tiers: [{ name: 'Finale', qualifiersPerPool: 2 }],
    });
    const u10 = await addCategory(app, setup, 'U10', 4, {
      format: 'POOLS_ONLY',
      poolCount: 1,
    });
    const phases = await prisma.competitionPhase.findMany({
      where: { categoryId: { in: [u11, u10] }, type: 'GROUP_STAGE' },
    });
    for (const phase of phases) {
      await setup
        .auth(
          request(app.getHttpServer()).post(
            `${setup.base}/phases/${phase.id}/generate-schedule`,
          ),
        )
        .send({ fieldIds: setup.fieldIds, startDateTime: START })
        .expect(201);
    }
    await setup
      .auth(
        request(app.getHttpServer()).post(
          `${setup.base}/categories/${u11}/knockout-phases/generate-matches`,
        ),
      )
      .send({ fieldIds: setup.fieldIds, breakAfterPoolsMinutes: 0 })
      .expect(201);

    expectCoherent(await scheduledMatches(prisma));
  });

  it('lengthens the break before the knockouts: only the knockouts move', async () => {
    const setup = await setUpTournament(app, 2);
    const preset = {
      format: 'POOLS_AND_KNOCKOUT',
      poolCount: 1,
      tiers: [{ name: 'Finale', qualifiersPerPool: 2 }],
    };
    await addCategory(app, setup, 'U11', 4, preset);
    await addCategory(app, setup, 'U10', 4, preset);
    await generateAll(setup).expect(201);
    const before = await scheduledMatches(prisma);

    const res = await setup
      .auth(request(app.getHttpServer()).post(`${setup.base}/schedule/shift`))
      .send({ minutes: 10, knockoutsOnly: true })
      .expect(201);
    expect((res.body as { moved: number }).moved).toBe(
      before.filter((m) => m.knockout).length,
    );
    const after = new Map(
      (await scheduledMatches(prisma)).map((m) => [m.id, m.start.getTime()]),
    );
    for (const match of before) {
      expect(after.get(match.id)! - match.start.getTime()).toBe(
        match.knockout ? 10 * 60_000 : 0,
      );
    }
    expectCoherent(await scheduledMatches(prisma));
  });

  it('moves every not-yet-played match of the tournament on a delay', async () => {
    const setup = await setUpTournament(app, 2);
    const preset = { format: 'POOLS_ONLY', poolCount: 1 };
    await addCategory(app, setup, 'U11', 4, preset);
    await addCategory(app, setup, 'U10', 4, preset);
    await generateAll(setup).expect(201);
    const before = await scheduledMatches(prisma);
    await prisma.match.update({
      where: { id: before[0].id },
      data: { status: MatchStatus.COMPLETED },
    });

    const res = await setup
      .auth(request(app.getHttpServer()).post(`${setup.base}/schedule/shift`))
      .send({ minutes: 10 })
      .expect(201);
    expect((res.body as { moved: number }).moved).toBe(before.length - 1);

    const after = new Map(
      (await scheduledMatches(prisma)).map((m) => [m.id, m.start.getTime()]),
    );
    for (const match of before) {
      const delta = after.get(match.id)! - match.start.getTime();
      expect(delta).toBe(match.id === before[0].id ? 0 : 10 * 60_000);
    }
  });
});
