import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp } from './utils/bootstrap-app';
import { resetDatabase } from './utils/reset-database';

interface AuthResponseBody {
  accessToken: string;
  organization?: { id: string };
}

interface MatchResponseBody {
  id: string;
  round: number;
  bracketSlot: number | null;
  isThirdPlaceMatch: boolean;
  placementBase: number;
  homeTeam: { id: string; name: string } | null;
  awayTeam: { id: string; name: string } | null;
  timeSlot: {
    id: string;
    startTime: string;
    field: { id: string; name: string };
  } | null;
}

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
  // register() no longer issues a session -- mark the test account verified
  // directly in DB (bypassing the email link) and log in for real tokens,
  // mirroring what a real user does after clicking the verification link.
  await app
    .get(PrismaService)
    .user.update({ where: { email }, data: { emailVerifiedAt: new Date() } });
  const loginRes = await request(app.getHttpServer())
    .post('/api/v1/auth/login')
    .send({ email, password })
    .expect(200);
  const { accessToken } = loginRes.body as AuthResponseBody;
  const meRes = await request(app.getHttpServer())
    .get('/api/v1/auth/me')
    .set('Authorization', `Bearer ${accessToken}`)
    .expect(200);
  const { organizations } = meRes.body as { organizations: { id: string }[] };
  return { accessToken, organizationId: organizations[0].id };
}

async function firstSportId(
  app: INestApplication<App>,
  accessToken: string,
): Promise<string> {
  const res = await request(app.getHttpServer())
    .get('/api/v1/sports')
    .set('Authorization', `Bearer ${accessToken}`)
    .expect(200);
  return (res.body as { id: string; scoreFormat: string }[]).find(
    (sport) => sport.scoreFormat === 'GOALS',
  )!.id;
}

function findMatch(
  matches: MatchResponseBody[],
  homeOrAway: string,
  other: string,
): MatchResponseBody {
  const match = matches.find(
    (m) =>
      (m.homeTeam?.name === homeOrAway && m.awayTeam?.name === other) ||
      (m.homeTeam?.name === other && m.awayTeam?.name === homeOrAway),
  );
  if (!match) {
    throw new Error(`Match ${homeOrAway} vs ${other} not found`);
  }
  return match;
}

describe('Knockout bracket generation and advancement (e2e)', () => {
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

  it('seeds round 1 from pool standings and auto-advances winners to the final and 3rd-place match', async () => {
    const { accessToken, organizationId } = await registerOrganizer(app);
    const sportId = await firstSportId(app, accessToken);
    const auth = (req: request.Test) =>
      req.set('Authorization', `Bearer ${accessToken}`);
    const base = `/api/v1/organizations/${organizationId}/tournaments`;

    const tournamentRes = await auth(request(app.getHttpServer()).post(base))
      .send({ name: 'Coupe', sportId })
      .expect(201);
    const tournamentId = (tournamentRes.body as { id: string }).id;

    const categoryRes = await auth(
      request(app.getHttpServer()).post(`${base}/${tournamentId}/categories`),
    )
      .send({ name: 'U10' })
      .expect(201);
    const categoryId = (categoryRes.body as { id: string }).id;

    const poolPhaseRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/categories/${categoryId}/phases`,
      ),
    )
      .send({ name: 'Phase de poules', type: 'GROUP_STAGE' })
      .expect(201);
    const poolPhaseId = (poolPhaseRes.body as { id: string }).id;

    const bracketPhaseRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/categories/${categoryId}/phases`,
      ),
    )
      .send({ name: 'Finale', type: 'KNOCKOUT' })
      .expect(201);
    const bracketPhaseId = (bracketPhaseRes.body as { id: string }).id;

    const bracketRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/phases/${bracketPhaseId}/knockout-bracket`,
      ),
    )
      .send({ name: 'Finale', size: 4, hasRankingMatch: true })
      .expect(201);
    const bracketId = (bracketRes.body as { id: string }).id;

    const groupRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/phases/${poolPhaseId}/groups`,
      ),
    )
      .send({ name: 'Poule A' })
      .expect(201);
    const groupId = (groupRes.body as { id: string }).id;

    const teamIds: Record<string, string> = {};
    for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta']) {
      const teamRes = await auth(
        request(app.getHttpServer()).post(`${base}/${tournamentId}/teams`),
      )
        .send({ name, categoryId })
        .expect(201);
      const teamId = (teamRes.body as { id: string }).id;
      teamIds[name] = teamId;
      await auth(
        request(app.getHttpServer()).patch(
          `${base}/${tournamentId}/teams/${teamId}/group`,
        ),
      )
        .send({ groupId })
        .expect(200);
    }

    await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/groups/${groupId}/qualification-rules`,
      ),
    )
      .send({ fromPosition: 1, toPosition: 4, targetPhaseId: bracketPhaseId })
      .expect(201);

    const venueRes = await auth(
      request(app.getHttpServer()).post(`${base}/${tournamentId}/venues`),
    )
      .send({ name: 'Stade' })
      .expect(201);
    const venueId = (venueRes.body as { id: string }).id;
    const fieldRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/venues/${venueId}/fields`,
      ),
    )
      .send({ name: 'Terrain 1' })
      .expect(201);
    const fieldId = (fieldRes.body as { id: string }).id;

    const generateRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/phases/${poolPhaseId}/generate-schedule`,
      ),
    )
      .send({ fieldIds: [fieldId], startDateTime: '2026-08-01T09:00:00.000Z' })
      .expect(201);
    const poolMatches = generateRes.body as MatchResponseBody[];

    const winnerScore = (
      match: MatchResponseBody,
      winnerName: string,
      goals: number,
    ) =>
      match.homeTeam?.name === winnerName
        ? { homeScore: goals, awayScore: 0 }
        : { homeScore: 0, awayScore: goals };

    // Alpha wins every match => 1st; Beta beats Gamma and Delta => 2nd;
    // Gamma beats Delta => 3rd; Delta => 4th.
    for (const [match, winner, goals] of [
      [findMatch(poolMatches, 'Alpha', 'Beta'), 'Alpha', 3],
      [findMatch(poolMatches, 'Alpha', 'Gamma'), 'Alpha', 2],
      [findMatch(poolMatches, 'Alpha', 'Delta'), 'Alpha', 1],
      [findMatch(poolMatches, 'Beta', 'Gamma'), 'Beta', 2],
      [findMatch(poolMatches, 'Beta', 'Delta'), 'Beta', 2],
      [findMatch(poolMatches, 'Gamma', 'Delta'), 'Gamma', 1],
    ] as const) {
      await auth(
        request(app.getHttpServer()).put(
          `${base}/${tournamentId}/matches/${match.id}/score`,
        ),
      )
        .send(winnerScore(match, winner, goals))
        .expect(200);
      await auth(
        request(app.getHttpServer()).post(
          `${base}/${tournamentId}/matches/${match.id}/score/validate`,
        ),
      ).expect(201);
    }

    // The organizer locks the pool scores, which reveals the bracket's teams.
    await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/phases/${poolPhaseId}/scores/validate`,
      ),
    ).expect(201);

    const generatedRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/knockout-brackets/${bracketId}/generate-matches`,
      ),
    ).expect(201);
    const generated = generatedRes.body as MatchResponseBody[];
    // Every round is created in one go now -- round 1 with real opponents,
    // round 2 (final + 3rd-place, since hasRankingMatch is true) as
    // undetermined placeholders, so the organizer can see/schedule the
    // whole bracket immediately instead of just the first round.
    expect(generated).toHaveLength(4);
    const round1 = generated.filter((m) => m.round === 1);
    expect(round1).toHaveLength(2);
    const placeholders = generated.filter((m) => m.round === 2);
    expect(placeholders).toHaveLength(2);
    expect(
      placeholders.every((m) => m.homeTeam === null && m.awayTeam === null),
    ).toBe(true);
    // Standard 4-team seeding: seed1 (Alpha) vs seed4 (Delta), seed2 (Beta) vs seed3 (Gamma).
    const alphaDelta = findMatch(round1, 'Alpha', 'Delta');
    const betaGamma = findMatch(round1, 'Beta', 'Gamma');

    // Regenerating is rejected once matches already exist.
    await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/knockout-brackets/${bracketId}/generate-matches`,
      ),
    ).expect(409);

    // Validating only one semifinal doesn't decide the final/3rd-place yet.
    await auth(
      request(app.getHttpServer()).put(
        `${base}/${tournamentId}/matches/${alphaDelta.id}/score`,
      ),
    )
      .send({ homeScore: 3, awayScore: 0 })
      .expect(200);
    await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/matches/${alphaDelta.id}/score/validate`,
      ),
    ).expect(201);

    let matchesRes = await auth(
      request(app.getHttpServer()).get(
        `${base}/${tournamentId}/knockout-brackets/${bracketId}/matches`,
      ),
    ).expect(200);
    const allMatchesSoFar = matchesRes.body as MatchResponseBody[];
    expect(allMatchesSoFar).toHaveLength(4);
    expect(
      allMatchesSoFar
        .filter((m) => m.round === 2)
        .every((m) => m.homeTeam === null && m.awayTeam === null),
    ).toBe(true);

    // Validating the second semifinal completes the round — the final and
    // the 3rd-place match (Gamma, the loser, is the only prior loser besides
    // Delta) should both appear automatically.
    await auth(
      request(app.getHttpServer()).put(
        `${base}/${tournamentId}/matches/${betaGamma.id}/score`,
      ),
    )
      .send({ homeScore: 2, awayScore: 1 })
      .expect(200);
    await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/matches/${betaGamma.id}/score/validate`,
      ),
    ).expect(201);

    matchesRes = await auth(
      request(app.getHttpServer()).get(
        `${base}/${tournamentId}/knockout-brackets/${bracketId}/matches`,
      ),
    ).expect(200);
    const allMatches = matchesRes.body as MatchResponseBody[];
    expect(allMatches).toHaveLength(4);

    const final = allMatches.find((m) => m.round === 2 && !m.isThirdPlaceMatch);
    const thirdPlace = allMatches.find(
      (m) => m.round === 2 && m.isThirdPlaceMatch,
    );
    expect(final).toBeTruthy();
    expect([final!.homeTeam?.name, final!.awayTeam?.name].sort()).toEqual([
      'Alpha',
      'Beta',
    ]);
    expect(thirdPlace).toBeTruthy();
    expect(
      [thirdPlace!.homeTeam?.name, thirdPlace!.awayTeam?.name].sort(),
    ).toEqual(['Delta', 'Gamma']);

    // Validating the final doesn't try to generate a 5th round.
    await auth(
      request(app.getHttpServer()).put(
        `${base}/${tournamentId}/matches/${final!.id}/score`,
      ),
    )
      .send({ homeScore: 1, awayScore: 0 })
      .expect(200);
    await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/matches/${final!.id}/score/validate`,
      ),
    ).expect(201);

    matchesRes = await auth(
      request(app.getHttpServer()).get(
        `${base}/${tournamentId}/knockout-brackets/${bracketId}/matches`,
      ),
    ).expect(200);
    expect(matchesRes.body as MatchResponseBody[]).toHaveLength(4);
  });

  it('decides every place of an 8-team bracket through placement matches', async () => {
    const { accessToken, organizationId } = await registerOrganizer(app);
    const sportId = await firstSportId(app, accessToken);
    const auth = (req: request.Test) =>
      req.set('Authorization', `Bearer ${accessToken}`);
    const base = `/api/v1/organizations/${organizationId}/tournaments`;
    const post = (path: string, body: object = {}) =>
      auth(request(app.getHttpServer()).post(`${base}${path}`)).send(body);

    const tournamentId = (
      (await post('', { name: 'Coupe', sportId }).expect(201)).body as {
        id: string;
      }
    ).id;
    const categoryId = (
      (await post(`/${tournamentId}/categories`, { name: 'U12' }).expect(201))
        .body as { id: string }
    ).id;
    const poolPhaseId = (
      (
        await post(`/${tournamentId}/categories/${categoryId}/phases`, {
          name: 'Poules',
          type: 'GROUP_STAGE',
        }).expect(201)
      ).body as { id: string }
    ).id;
    const bracketPhaseId = (
      (
        await post(`/${tournamentId}/categories/${categoryId}/phases`, {
          name: 'Tableau',
          type: 'KNOCKOUT',
        }).expect(201)
      ).body as { id: string }
    ).id;
    const bracketId = (
      (
        await post(
          `/${tournamentId}/phases/${bracketPhaseId}/knockout-bracket`,
          {
            name: 'Tableau',
            size: 8,
            fullPlacement: true,
          },
        ).expect(201)
      ).body as { id: string }
    ).id;
    const groupId = (
      (
        await post(`/${tournamentId}/phases/${poolPhaseId}/groups`, {
          name: 'Poule A',
        }).expect(201)
      ).body as { id: string }
    ).id;

    // T1 beats everyone, T2 everyone but T1... => pool order T1..T8.
    const names = ['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8'];
    for (const name of names) {
      const teamId = (
        (await post(`/${tournamentId}/teams`, { name, categoryId }).expect(201))
          .body as { id: string }
      ).id;
      await auth(
        request(app.getHttpServer()).patch(
          `${base}/${tournamentId}/teams/${teamId}/group`,
        ),
      )
        .send({ groupId })
        .expect(200);
    }
    await post(`/${tournamentId}/groups/${groupId}/qualification-rules`, {
      fromPosition: 1,
      toPosition: 8,
      targetPhaseId: bracketPhaseId,
    }).expect(201);
    const venueId = (
      (await post(`/${tournamentId}/venues`, { name: 'Stade' }).expect(201))
        .body as { id: string }
    ).id;
    const fieldId = (
      (
        await post(`/${tournamentId}/venues/${venueId}/fields`, {
          name: 'Terrain 1',
        }).expect(201)
      ).body as { id: string }
    ).id;

    // The home team wins every match it is given, unless told otherwise.
    const play = async (match: MatchResponseBody, homeWins: boolean) => {
      await auth(
        request(app.getHttpServer()).put(
          `${base}/${tournamentId}/matches/${match.id}/score`,
        ),
      )
        .send(
          homeWins
            ? { homeScore: 1, awayScore: 0 }
            : { homeScore: 0, awayScore: 1 },
        )
        .expect(200);
      await post(`/${tournamentId}/matches/${match.id}/score/validate`).expect(
        201,
      );
    };
    const strength = (team: { name: string } | null) =>
      names.indexOf(team?.name ?? '');

    const poolMatches = (
      await post(`/${tournamentId}/phases/${poolPhaseId}/generate-schedule`, {
        fieldIds: [fieldId],
        startDateTime: '2026-08-01T09:00:00.000Z',
      }).expect(201)
    ).body as MatchResponseBody[];
    for (const match of poolMatches) {
      await play(match, strength(match.homeTeam) < strength(match.awayTeam));
    }
    await post(`/${tournamentId}/phases/${poolPhaseId}/scores/validate`).expect(
      201,
    );

    const generated = (
      await post(
        `/${tournamentId}/knockout-brackets/${bracketId}/generate-matches`,
      ).expect(201)
    ).body as MatchResponseBody[];
    // 4 quarterfinals, then 4 matches a round: every team plays 3 times.
    expect(generated).toHaveLength(12);

    const listMatches = async () =>
      (
        await auth(
          request(app.getHttpServer()).get(
            `${base}/${tournamentId}/knockout-brackets/${bracketId}/matches`,
          ),
        ).expect(200)
      ).body as MatchResponseBody[];

    // The better seed wins every match, round after round.
    for (const round of [1, 2, 3]) {
      const roundMatches = (await listMatches()).filter(
        (m) => m.round === round,
      );
      expect(roundMatches).toHaveLength(4);
      for (const match of roundMatches) {
        expect(match.homeTeam && match.awayTeam).toBeTruthy();
        await play(match, strength(match.homeTeam) < strength(match.awayTeam));
      }
    }

    const finals = (await listMatches()).filter((m) => m.round === 3);
    const pairOf = (base: number) => {
      const match = finals.find((m) => m.placementBase === base)!;
      return [match.homeTeam?.name, match.awayTeam?.name].sort();
    };
    expect(pairOf(1)).toEqual(['T1', 'T2']);
    expect(pairOf(3)).toEqual(['T3', 'T4']);
    expect(pairOf(5)).toEqual(['T5', 'T6']);
    expect(pairOf(7)).toEqual(['T7', 'T8']);
  });

  it('schedules every round onto chosen fields up front, so the semifinal and final land pre-scheduled the moment they exist', async () => {
    const { accessToken, organizationId } = await registerOrganizer(app);
    const sportId = await firstSportId(app, accessToken);
    const auth = (req: request.Test) =>
      req.set('Authorization', `Bearer ${accessToken}`);
    const base = `/api/v1/organizations/${organizationId}/tournaments`;

    const tournamentRes = await auth(request(app.getHttpServer()).post(base))
      .send({ name: 'Coupe', sportId })
      .expect(201);
    const tournamentId = (tournamentRes.body as { id: string }).id;

    const categoryRes = await auth(
      request(app.getHttpServer()).post(`${base}/${tournamentId}/categories`),
    )
      .send({ name: 'U10' })
      .expect(201);
    const categoryId = (categoryRes.body as { id: string }).id;

    const poolPhaseRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/categories/${categoryId}/phases`,
      ),
    )
      .send({ name: 'Phase de poules', type: 'GROUP_STAGE' })
      .expect(201);
    const poolPhaseId = (poolPhaseRes.body as { id: string }).id;

    const bracketPhaseRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/categories/${categoryId}/phases`,
      ),
    )
      .send({ name: 'Finale', type: 'KNOCKOUT' })
      .expect(201);
    const bracketPhaseId = (bracketPhaseRes.body as { id: string }).id;

    const bracketRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/phases/${bracketPhaseId}/knockout-bracket`,
      ),
    )
      .send({ name: 'Finale', size: 4, hasRankingMatch: true })
      .expect(201);
    const bracketId = (bracketRes.body as { id: string }).id;

    const groupRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/phases/${poolPhaseId}/groups`,
      ),
    )
      .send({ name: 'Poule A' })
      .expect(201);
    const groupId = (groupRes.body as { id: string }).id;

    for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta']) {
      const teamRes = await auth(
        request(app.getHttpServer()).post(`${base}/${tournamentId}/teams`),
      )
        .send({ name, categoryId })
        .expect(201);
      const teamId = (teamRes.body as { id: string }).id;
      await auth(
        request(app.getHttpServer()).patch(
          `${base}/${tournamentId}/teams/${teamId}/group`,
        ),
      )
        .send({ groupId })
        .expect(200);
    }

    await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/groups/${groupId}/qualification-rules`,
      ),
    )
      .send({ fromPosition: 1, toPosition: 4, targetPhaseId: bracketPhaseId })
      .expect(201);

    const venueRes = await auth(
      request(app.getHttpServer()).post(`${base}/${tournamentId}/venues`),
    )
      .send({ name: 'Stade' })
      .expect(201);
    const venueId = (venueRes.body as { id: string }).id;
    const fieldRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/venues/${venueId}/fields`,
      ),
    )
      .send({ name: 'Terrain 1' })
      .expect(201);
    const fieldId = (fieldRes.body as { id: string }).id;

    const generateRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/phases/${poolPhaseId}/generate-schedule`,
      ),
    )
      .send({ fieldIds: [fieldId], startDateTime: '2026-08-01T09:00:00.000Z' })
      .expect(201);
    const poolMatches = generateRes.body as MatchResponseBody[];

    const winnerScore = (
      match: MatchResponseBody,
      winnerName: string,
      goals: number,
    ) =>
      match.homeTeam?.name === winnerName
        ? { homeScore: goals, awayScore: 0 }
        : { homeScore: 0, awayScore: goals };

    for (const [match, winner, goals] of [
      [findMatch(poolMatches, 'Alpha', 'Beta'), 'Alpha', 3],
      [findMatch(poolMatches, 'Alpha', 'Gamma'), 'Alpha', 2],
      [findMatch(poolMatches, 'Alpha', 'Delta'), 'Alpha', 1],
      [findMatch(poolMatches, 'Beta', 'Gamma'), 'Beta', 2],
      [findMatch(poolMatches, 'Beta', 'Delta'), 'Beta', 2],
      [findMatch(poolMatches, 'Gamma', 'Delta'), 'Gamma', 1],
    ] as const) {
      await auth(
        request(app.getHttpServer()).put(
          `${base}/${tournamentId}/matches/${match.id}/score`,
        ),
      )
        .send(winnerScore(match, winner, goals))
        .expect(200);
      await auth(
        request(app.getHttpServer()).post(
          `${base}/${tournamentId}/matches/${match.id}/score/validate`,
        ),
      ).expect(201);
    }

    // Locking the pool scores reveals the bracket's teams.
    await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/phases/${poolPhaseId}/scores/validate`,
      ),
    ).expect(201);

    // Schedule every round (quarterfinal here is round 1, final+3rd-place is
    // round 2) onto the same field up front -- this is the part under test.
    const bracketMatchesRes = await auth(
      request(app.getHttpServer()).post(
        `${base}/${tournamentId}/knockout-brackets/${bracketId}/generate-matches`,
      ),
    )
      .send({
        fieldIds: [fieldId],
        startDateTime: '2026-08-02T09:00:00.000Z',
        matchDurationMinutes: 20,
        breakDurationMinutes: 5,
      })
      .expect(201);
    const generated = bracketMatchesRes.body as MatchResponseBody[];
    // All 4 matches exist immediately: 2 quarterfinals with real opponents,
    // and the final + 3rd-place as undetermined placeholders -- every one
    // of them already has its own time slot on the field chosen above.
    expect(generated).toHaveLength(4);
    expect(generated.every((match) => match.timeSlot !== null)).toBe(true);
    const placeholdersBefore = generated.filter((m) => m.round === 2);
    expect(
      placeholdersBefore.every(
        (m) => m.homeTeam === null && m.awayTeam === null,
      ),
    ).toBe(true);

    const round1 = generated.filter((m) => m.round === 1);
    const alphaDelta = findMatch(round1, 'Alpha', 'Delta');
    const betaGamma = findMatch(round1, 'Beta', 'Gamma');

    for (const [match, homeScore, awayScore] of [
      [alphaDelta, 3, 0],
      [betaGamma, 2, 1],
    ] as const) {
      await auth(
        request(app.getHttpServer()).put(
          `${base}/${tournamentId}/matches/${match.id}/score`,
        ),
      )
        .send({ homeScore, awayScore })
        .expect(200);
      await auth(
        request(app.getHttpServer()).post(
          `${base}/${tournamentId}/matches/${match.id}/score/validate`,
        ),
      ).expect(201);
    }

    const matchesRes = await auth(
      request(app.getHttpServer()).get(
        `${base}/${tournamentId}/knockout-brackets/${bracketId}/matches`,
      ),
    ).expect(200);
    const allMatches = matchesRes.body as MatchResponseBody[];
    expect(allMatches).toHaveLength(4);
    const final = allMatches.find((m) => m.round === 2 && !m.isThirdPlaceMatch);
    const thirdPlace = allMatches.find(
      (m) => m.round === 2 && m.isThirdPlaceMatch,
    );
    const finalPlaceholder = placeholdersBefore.find(
      (m) => !m.isThirdPlaceMatch,
    );
    const thirdPlacePlaceholder = placeholdersBefore.find(
      (m) => m.isThirdPlaceMatch,
    );

    expect(final).toBeTruthy();
    // Same match row filled in, not a fresh one -- same id, same pre-chosen slot.
    expect(final!.id).toBe(finalPlaceholder!.id);
    expect(final!.timeSlot?.id).toBe(finalPlaceholder!.timeSlot!.id);
    expect([final!.homeTeam?.name, final!.awayTeam?.name].sort()).toEqual([
      'Alpha',
      'Beta',
    ]);

    expect(thirdPlace).toBeTruthy();
    expect(thirdPlace!.id).toBe(thirdPlacePlaceholder!.id);
    expect(thirdPlace!.timeSlot?.id).toBe(thirdPlacePlaceholder!.timeSlot!.id);
    // Confirms they landed on genuinely different, pre-scheduled slots rather
    // than both coincidentally pointing at the same one.
    expect(final!.timeSlot!.id).not.toBe(thirdPlace!.timeSlot!.id);
  });
});
