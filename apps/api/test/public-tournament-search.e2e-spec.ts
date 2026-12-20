import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { PrismaService } from '../src/prisma/prisma.service';
import { createTestApp } from './utils/bootstrap-app';
import { makeTournamentPublishable } from './utils/make-tournament-publishable';
import { resetDatabase } from './utils/reset-database';

interface AuthResponseBody {
  accessToken: string;
}

describe('Public tournament directory search (e2e)', () => {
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

  // Registers one organizer, publishes one tournament for them with the
  // given fields, and returns everything a filter test might need.
  async function registerAndPublishTournament(
    organizerEmail: string,
    organizationName: string,
    tournamentFields: {
      name: string;
      sportId: string;
      startDate?: string;
      venue?: { name: string; address: string };
    },
  ) {
    const password = 'a-very-strong-password';
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        email: organizerEmail,
        password,
        firstName: 'Ada',
        lastName: 'Lovelace',
        organizationName,
      })
      .expect(201);
    await prisma.user.update({
      where: { email: organizerEmail },
      data: { emailVerifiedAt: new Date() },
    });
    const loginRes = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: organizerEmail, password })
      .expect(200);
    const { accessToken } = loginRes.body as AuthResponseBody;
    const meRes = await request(app.getHttpServer())
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`)
      .expect(200);
    const organizationId = (meRes.body as { organizations: { id: string }[] })
      .organizations[0].id;
    const auth = (req: request.Test) =>
      req.set('Authorization', `Bearer ${accessToken}`);
    const base = `/api/v1/organizations/${organizationId}/tournaments`;

    const tournamentRes = await auth(request(app.getHttpServer()).post(base))
      .send({
        name: tournamentFields.name,
        sportId: tournamentFields.sportId,
        startDate: tournamentFields.startDate,
      })
      .expect(201);
    const tournamentId = (tournamentRes.body as { id: string }).id;
    const slug = (tournamentRes.body as { slug: string }).slug;

    if (tournamentFields.venue) {
      const venueRes = await auth(
        request(app.getHttpServer()).post(`${base}/${tournamentId}/venues`),
      )
        .send(tournamentFields.venue)
        .expect(201);
      const venueId = (venueRes.body as { id: string }).id;
      await auth(
        request(app.getHttpServer()).post(
          `${base}/${tournamentId}/venues/${venueId}/fields`,
        ),
      )
        .send({ name: 'Terrain 1' })
        .expect(201);
    }

    await makeTournamentPublishable(app, auth, base, tournamentId);
    await auth(
      request(app.getHttpServer()).post(`${base}/${tournamentId}/publish`),
    ).expect(200);

    return { organizationId, organizationName, tournamentId, slug };
  }

  it('lists every listed+published tournament, without an organizer line when no club is linked, and a total count', async () => {
    const sportRes = await request(app.getHttpServer())
      .get('/api/v1/sports')
      .expect(200);
    const sportId = (
      sportRes.body as { id: string; scoreFormat: string }[]
    ).find((sport) => sport.scoreFormat === 'GOALS')!.id;

    const a = await registerAndPublishTournament(
      'ada@example.com',
      'Ada Tournaments',
      { name: 'Coupe A', sportId },
    );
    const b = await registerAndPublishTournament(
      'grace@example.com',
      'Grace Tournaments',
      { name: 'Coupe B', sportId },
    );

    const res = await request(app.getHttpServer())
      .get('/api/v1/public/tournaments/search')
      .expect(200);
    const body = res.body as {
      items: Record<string, unknown>[];
      total: number;
    };
    expect(body.total).toBe(2);
    expect(body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          slug: a.slug,
          organizerName: null,
        }),
        expect.objectContaining({
          slug: b.slug,
          organizerName: null,
        }),
      ]),
    );
  });

  it('filters by name, sport, location and start date, each independently', async () => {
    const sportsRes = await request(app.getHttpServer())
      .get('/api/v1/sports')
      .expect(200);
    const sports = sportsRes.body as { id: string; name: string }[];
    const [sportOne, sportTwo] = sports;

    const near = await registerAndPublishTournament(
      'near@example.com',
      'Near Org',
      {
        name: 'Coupe de Printemps',
        sportId: sportOne.id,
        startDate: '2027-03-01T00:00:00.000Z',
        venue: { name: 'Stade de Vancouver', address: '1 rue du Stade' },
      },
    );
    const far = await registerAndPublishTournament(
      'far@example.com',
      'Far Org',
      {
        name: 'Coupe Automnale',
        sportId: sportTwo.id,
        startDate: '2027-11-01T00:00:00.000Z',
        venue: { name: 'Gymnase de Lyon', address: '2 avenue du Sport' },
      },
    );

    const search = (query: string) =>
      request(app.getHttpServer())
        .get(`/api/v1/public/tournaments/search?${query}`)
        .expect(200)
        .then((res) =>
          (res.body as { items: { slug: string }[] }).items.map((i) => i.slug),
        );

    await expect(search('q=Printemps')).resolves.toEqual([near.slug]);
    await expect(search(`sportId=${sportTwo.id}`)).resolves.toEqual([far.slug]);
    await expect(search('location=Vancouver')).resolves.toEqual([near.slug]);
    await expect(search('dateFrom=2027-06-01')).resolves.toEqual([far.slug]);
  });

  it('paginates with page/pageSize', async () => {
    const sportRes = await request(app.getHttpServer())
      .get('/api/v1/sports')
      .expect(200);
    const sportId = (
      sportRes.body as { id: string; scoreFormat: string }[]
    ).find((sport) => sport.scoreFormat === 'GOALS')!.id;

    await registerAndPublishTournament('one@example.com', 'Org One', {
      name: 'Coupe Un',
      sportId,
    });
    await registerAndPublishTournament('two@example.com', 'Org Two', {
      name: 'Coupe Deux',
      sportId,
    });

    const page1 = await request(app.getHttpServer())
      .get('/api/v1/public/tournaments/search?pageSize=1&page=1')
      .expect(200);
    const page2 = await request(app.getHttpServer())
      .get('/api/v1/public/tournaments/search?pageSize=1&page=2')
      .expect(200);
    const body1 = page1.body as { items: unknown[]; total: number };
    const body2 = page2.body as { items: unknown[]; total: number };
    expect(body1.items).toHaveLength(1);
    expect(body2.items).toHaveLength(1);
    expect(body1.total).toBe(2);
    expect(body2.total).toBe(2);
    expect(body1.items).not.toEqual(body2.items);
  });

  it('counts the places taken as the teams in the tournament, the organizer-added ones included', async () => {
    const sportRes = await request(app.getHttpServer())
      .get('/api/v1/sports')
      .expect(200);
    const sportId = (
      sportRes.body as { id: string; scoreFormat: string }[]
    ).find((sport) => sport.scoreFormat === 'GOALS')!.id;
    const { tournamentId, slug } = await registerAndPublishTournament(
      'full@example.com',
      'Full Org',
      { name: 'Coupe Pleine', sportId },
    );
    await prisma.tournament.update({
      where: { id: tournamentId },
      data: { registrationsOpen: true },
    });
    await prisma.team.deleteMany({ where: { tournamentId } });
    const categories = await prisma.category.findMany({
      where: { tournamentId },
    });
    await prisma.category.updateMany({
      where: { tournamentId },
      data: { maxTeams: null },
    });
    await prisma.category.update({
      where: { id: categories[0].id },
      data: { maxTeams: 3 },
    });
    await prisma.category.deleteMany({
      where: { tournamentId, id: { not: categories[0].id } },
    });
    // Two teams the organizer typed in (no registration request) and one
    // unclaimed quick-plateau slot, which holds no place.
    await prisma.team.createMany({
      data: ['Lions', 'Tigres', 'Équipe 3'].map((name) => ({
        tournamentId,
        categoryId: categories[0].id,
        name,
      })),
    });

    const res = await request(app.getHttpServer())
      .get('/api/v1/public/tournaments/search?registration=open')
      .expect(200);
    const item = (
      res.body as {
        items: { slug: string; registration: unknown }[];
      }
    ).items.find((i) => i.slug === slug);
    expect(item?.registration).toEqual(
      expect.objectContaining({ taken: 2, total: 3 }),
    );
  });

  it('names a category already full, and lists the full tournaments last under « Inscriptions ouvertes »', async () => {
    const sportRes = await request(app.getHttpServer())
      .get('/api/v1/sports')
      .expect(200);
    const sportId = (
      sportRes.body as { id: string; scoreFormat: string }[]
    ).find((sport) => sport.scoreFormat === 'GOALS')!.id;
    // Created first, so newest-first would list it last: the full one must
    // still end up after it.
    const roomy = await registerAndPublishTournament(
      'roomy@example.com',
      'Roomy Org',
      { name: 'Coupe Deux Catégories', sportId },
    );
    const full = await registerAndPublishTournament(
      'packed@example.com',
      'Packed Org',
      { name: 'Coupe Complète', sportId },
    );
    async function setUp(
      tournamentId: string,
      categories: { name: string; maxTeams: number; teams: number }[],
    ) {
      await prisma.tournament.update({
        where: { id: tournamentId },
        data: { registrationsOpen: true },
      });
      await prisma.team.deleteMany({ where: { tournamentId } });
      const existing = await prisma.category.findMany({
        where: { tournamentId },
        orderBy: { position: 'asc' },
      });
      await prisma.category.deleteMany({
        where: { tournamentId, id: { not: existing[0].id } },
      });
      for (const [index, category] of categories.entries()) {
        const row =
          index === 0
            ? await prisma.category.update({
                where: { id: existing[0].id },
                data: { name: category.name, maxTeams: category.maxTeams },
              })
            : await prisma.category.create({
                data: {
                  tournamentId,
                  name: category.name,
                  maxTeams: category.maxTeams,
                  position: index,
                },
              });
        await prisma.team.createMany({
          data: Array.from({ length: category.teams }, (_, n) => ({
            tournamentId,
            categoryId: row.id,
            name: `${category.name} club ${n + 1}`,
          })),
        });
      }
    }
    await setUp(roomy.tournamentId, [
      { name: 'U11', maxTeams: 2, teams: 2 },
      { name: 'U13', maxTeams: 4, teams: 1 },
    ]);
    await setUp(full.tournamentId, [{ name: 'U9', maxTeams: 2, teams: 2 }]);

    const res = await request(app.getHttpServer())
      .get('/api/v1/public/tournaments/search?registration=open')
      .expect(200);
    const items = (
      res.body as {
        items: {
          slug: string;
          registration: {
            taken: number;
            total: number;
            fullCategories: string[];
          };
        }[];
      }
    ).items;
    expect(items.map((i) => i.slug)).toEqual([roomy.slug, full.slug]);
    expect(items[0].registration).toEqual(
      expect.objectContaining({ taken: 3, total: 6, fullCategories: ['U11'] }),
    );
    expect(items[1].registration).toEqual(
      expect.objectContaining({ taken: 2, total: 2, fullCategories: [] }),
    );
  });
});
