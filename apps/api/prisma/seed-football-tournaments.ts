// Seeds 10 football tournaments organized by small clubs of the FFF club
// directory, in small towns: 5 already played (every result entered and
// validated, final standings), 5 to come (calendar made, registrations
// closed). Varied structures: pools + knockout, championship (single or
// home-and-away), knockout only with every place played, multi-category.
//
// Organizers and teams are real clubs of the directory (FffClub), so the
// teams get their official crest (imported by the API, as when an organizer
// picks a club). Teams are drawn among the organizer's department's clubs,
// leaving out the big towns, futsal and company clubs; the draw is seeded,
// so a re-run gives the same teams as long as the directory doesn't change.
//
// Everything goes through the API (structure presets, full calendar, scores)
// except what a script can't do through it: marking the account's email
// verified, and marking the publication order of a tournament past the free
// tier paid (no Stripe).
//
// Re-running it first removes the previous run's organization (same exact
// name) and account, so the tournaments never pile up.
//
// Usage (from apps/api): npm run build && node dist/prisma/seed-football-tournaments.js
// Env: API_URL (default http://localhost:3000/api/v1), DATABASE_URL,
// API_CALL_DELAY_MS (default 250: the API allows 300 requests a minute).

import 'dotenv/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, PublicTheme } from '../generated/prisma/client';

const API = process.env.API_URL ?? 'http://localhost:3000/api/v1';
const API_CALL_DELAY_MS = Number(process.env.API_CALL_DELAY_MS ?? 250);
const ORGANIZATION_NAME = 'Tournois Foot France';
// The organizer account's sign-in: SEED_ORGANIZER_EMAIL / _PASSWORD (a real
// mailbox lets its owner reset the password), else a fixed example address.
const EMAIL =
  process.env.SEED_ORGANIZER_EMAIL ?? 'tournois-foot-france@example.com';
// The default password is for a local run only (this repository is public):
// anywhere else it must come from SEED_ORGANIZER_PASSWORD (a GitHub secret).
const PASSWORD =
  process.env.SEED_ORGANIZER_PASSWORD ??
  (/\/\/(localhost|127\.0\.0\.1)[:/]/.test(API) ? 'TournoisFoot-2026!' : '');
if (!PASSWORD) {
  throw new Error('SEED_ORGANIZER_PASSWORD is required outside localhost.');
}

// The header picture matching each theme -- RECOMMENDED_HEADER_BACKGROUND in
// src/tournaments/dto/set-header-background-preset.dto.ts, copied here: the
// migrate image this runs in only ships dist/prisma.
const THEME_HEADER: Record<PublicTheme, string> = {
  INK_SIGNAL: 'bleu',
  PULSE_EMBER: 'marron',
  NEON_COURT: 'violet',
  FRESH_PITCH: 'vert',
  CRIMSON_CHARGE: 'rouge',
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(
  method: string,
  path: string,
  token: string | null,
  body?: unknown,
) {
  await sleep(API_CALL_DELAY_MS);
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`${method} ${path} -> ${res.status}: ${text}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

// Deterministic pseudo-random numbers (mulberry32), seeded per tournament.
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface CategorySpec {
  name: string;
  format: string;
  teams: number;
  preset:
    | { format: 'POOLS_ONLY'; poolCount: number; doubleRoundRobin?: boolean }
    | {
        format: 'POOLS_AND_KNOCKOUT';
        poolCount: number;
        qualifiersPerPool: number;
        bestOfPosition?: { position: number; bestCount: number };
        hasRankingMatch?: boolean;
        fullPlacement?: boolean;
      }
    | {
        format: 'KNOCKOUT_ONLY';
        hasRankingMatch?: boolean;
        fullPlacement?: boolean;
      };
  matchMinutes: number;
  // Clubs' names must contain one of these words (e.g. veterans).
  only?: RegExp;
}

interface TournamentSpec {
  name: string;
  organizerCode: string;
  department: string;
  postalCode: string;
  town: string;
  // Local day, the first match at 9:00 Paris time.
  date: string;
  // Closest public theme to the organizer's crest colors (picked by eye).
  theme: PublicTheme;
  fields: number;
  played: boolean;
  categories: CategorySpec[];
}

// Clubs of the department's big towns, left out of the draw (small clubs only).
const BIG_TOWNS: Record<string, RegExp> = {
  '73': /chamb[eé]r|aix.les.bains|albertville/i,
  '63': /clermont|cournon|riom|issoire|thiers|chamali[eè]res|aubi[eè]re/i,
  '22': /brieuc|lannion|dinan|guingamp|plérin|plerin/i,
  '09': /foix|pamiers/i,
  '24': /p[eé]rigueux|bergerac|sarlat|tr[eé]lissac|boulazac|coulounieix/i,
  '40': /mont.de.marsan|\bdax\b/i,
  '21': /dijon|beaun|chenôve|chenove|talant/i,
  '01': /bourg.en.bresse|oyonnax|ambérieu|amberieu/i,
  '71': /m[aâ]con|chalon|montceau|le creusot/i,
  '26': /valence|valentin|mont[eé]limar|romans/i,
};
const EXCLUDED =
  /futsal|entreprise|corpo|asptt|\bcheminot|police|pompier|amicale du personnel|du personnel|bataillon|foot ?5|grenoble|lyon|militaire|\bcsa\b|veteran|vétéran|loisir|f[eé]minin|\bfoot.?en.?salle|beach/i;

const TOURNAMENTS: TournamentSpec[] = [
  {
    name: 'Tournoi de la Toussaint U11',
    organizerCode: '514438',
    department: '73',
    postalCode: '73170',
    town: 'Yenne',
    date: '2026-10-31',
    theme: 'CRIMSON_CHARGE',
    fields: 3,
    played: true,
    categories: [
      {
        name: 'U11',
        format: '8 vs 8',
        teams: 12,
        matchMinutes: 12,
        preset: {
          format: 'POOLS_AND_KNOCKOUT',
          poolCount: 3,
          qualifiersPerPool: 2,
          bestOfPosition: { position: 3, bestCount: 2 },
          hasRankingMatch: true,
        },
      },
    ],
  },
  {
    name: "Challenge d'automne U13",
    organizerCode: '506458',
    department: '63',
    postalCode: '63600',
    town: 'Ambert',
    date: '2026-11-11',
    theme: 'FRESH_PITCH',
    fields: 2,
    played: true,
    categories: [
      {
        name: 'U13',
        format: '8 vs 8',
        teams: 8,
        matchMinutes: 14,
        preset: { format: 'POOLS_ONLY', poolCount: 1 },
      },
    ],
  },
  {
    name: 'Tournoi U9 / U11',
    organizerCode: '549518',
    department: '22',
    postalCode: '22600',
    town: 'Loudéac',
    date: '2026-11-29',
    theme: 'PULSE_EMBER',
    fields: 4,
    played: true,
    categories: [
      {
        name: 'U9',
        format: '5 vs 5',
        teams: 6,
        matchMinutes: 10,
        preset: {
          format: 'POOLS_AND_KNOCKOUT',
          poolCount: 2,
          qualifiersPerPool: 2,
          hasRankingMatch: false,
        },
      },
      {
        name: 'U11',
        format: '8 vs 8',
        teams: 8,
        matchMinutes: 12,
        preset: {
          format: 'POOLS_AND_KNOCKOUT',
          poolCount: 2,
          qualifiersPerPool: 2,
          hasRankingMatch: false,
        },
      },
    ],
  },
  {
    name: 'Tournoi en salle U15 Féminines',
    organizerCode: '551240',
    department: '09',
    postalCode: '09500',
    town: 'Mirepoix',
    date: '2026-12-06',
    theme: 'INK_SIGNAL',
    fields: 1,
    played: true,
    categories: [
      {
        name: 'U15 F',
        format: '5 vs 5',
        teams: 6,
        matchMinutes: 10,
        preset: { format: 'POOLS_ONLY', poolCount: 1, doubleRoundRobin: true },
      },
    ],
  },
  {
    name: 'Coupe de Noël Seniors',
    organizerCode: '590252',
    department: '24',
    postalCode: '24300',
    town: 'Nontron',
    date: '2026-12-20',
    theme: 'PULSE_EMBER',
    fields: 2,
    played: true,
    categories: [
      {
        name: 'Seniors',
        format: '5 vs 5',
        teams: 8,
        matchMinutes: 15,
        preset: { format: 'KNOCKOUT_ONLY', fullPlacement: true },
      },
    ],
  },
  {
    name: 'Tournoi des Rois U11',
    organizerCode: '505774',
    department: '40',
    postalCode: '40700',
    town: 'Hagetmau',
    date: '2027-01-10',
    theme: 'INK_SIGNAL',
    fields: 4,
    played: false,
    categories: [
      {
        name: 'U11',
        format: '8 vs 8',
        teams: 16,
        matchMinutes: 12,
        preset: {
          format: 'POOLS_AND_KNOCKOUT',
          poolCount: 4,
          qualifiersPerPool: 2,
          hasRankingMatch: true,
        },
      },
    ],
  },
  {
    name: 'Tournoi de Pâques U7',
    organizerCode: '552236',
    department: '21',
    postalCode: '21210',
    town: 'Saulieu',
    date: '2027-04-03',
    theme: 'INK_SIGNAL',
    fields: 2,
    played: false,
    categories: [
      {
        name: 'U7',
        format: '4 vs 4',
        teams: 6,
        matchMinutes: 8,
        preset: { format: 'POOLS_ONLY', poolCount: 1 },
      },
    ],
  },
  {
    name: 'Challenge de printemps U13 / U15',
    organizerCode: '504391',
    department: '01',
    postalCode: '01150',
    town: 'Lagnieu',
    date: '2027-04-18',
    theme: 'FRESH_PITCH',
    fields: 3,
    played: false,
    categories: [
      {
        name: 'U13',
        format: '8 vs 8',
        teams: 8,
        matchMinutes: 14,
        preset: {
          format: 'POOLS_AND_KNOCKOUT',
          poolCount: 2,
          qualifiersPerPool: 2,
          hasRankingMatch: false,
        },
      },
      {
        name: 'U15',
        format: '11 vs 11',
        teams: 8,
        matchMinutes: 20,
        preset: {
          format: 'POOLS_AND_KNOCKOUT',
          poolCount: 2,
          qualifiersPerPool: 2,
          hasRankingMatch: false,
        },
      },
    ],
  },
  {
    name: 'Coupe des Vétérans',
    organizerCode: '506915',
    department: '71',
    postalCode: '71250',
    town: 'Cluny',
    date: '2027-05-08',
    theme: 'NEON_COURT',
    fields: 2,
    played: false,
    categories: [
      {
        name: 'Vétérans',
        format: '11 vs 11',
        teams: 8,
        matchMinutes: 25,
        preset: {
          format: 'POOLS_AND_KNOCKOUT',
          poolCount: 2,
          qualifiersPerPool: 2,
          hasRankingMatch: false,
        },
      },
    ],
  },
  {
    name: 'Tournoi de Pentecôte U17',
    organizerCode: '504287',
    department: '26',
    postalCode: '26110',
    town: 'Nyons',
    date: '2027-05-15',
    theme: 'PULSE_EMBER',
    fields: 3,
    played: false,
    categories: [
      {
        name: 'U17',
        format: '11 vs 11',
        teams: 12,
        matchMinutes: 20,
        preset: {
          format: 'POOLS_AND_KNOCKOUT',
          poolCount: 3,
          qualifiersPerPool: 2,
          bestOfPosition: { position: 3, bestCount: 2 },
          fullPlacement: true,
        },
      },
    ],
  },
];

// 9:00 in Paris on that day (UTC+1 in winter, UTC+2 from the last Sunday of
// March to the last Sunday of October).
function nineAmParis(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const lastSunday = (month: number) => {
    const last = new Date(Date.UTC(y, month, 0));
    return last.getUTCDate() - last.getUTCDay();
  };
  const summer =
    (m > 3 && m < 10) ||
    (m === 3 && d >= lastSunday(3)) ||
    (m === 10 && d < lastSunday(10));
  return new Date(Date.UTC(y, m - 1, d, summer ? 7 : 8)).toISOString();
}

// Goals for a match: the stronger team scores more on average; youth
// matches stay low-scoring. Draws possible, settled on penalties in a
// knockout match.
function resultFor(
  random: () => number,
  home: number,
  away: number,
  knockout: boolean,
) {
  const goals = (strength: number, other: number) => {
    const mean = Math.max(0.3, 1.3 + (strength - other) / 25);
    // Poisson draw.
    let k = 0;
    let p = Math.exp(-mean);
    let s = p;
    const u = random();
    while (u > s && k < 8) {
      k++;
      p *= mean / k;
      s += p;
    }
    return k;
  };
  const homeScore = goals(home, away);
  const awayScore = goals(away, home);
  if (!knockout || homeScore !== awayScore) {
    return { homeScore, awayScore };
  }
  const homeWins = random() < 0.5 + (home - away) / 100;
  const winner = 3 + Math.floor(random() * 3);
  const loser = winner - 1 - Math.floor(random() * 2);
  return {
    homeScore,
    awayScore,
    homePenaltyScore: homeWins ? winner : loser,
    awayPenaltyScore: homeWins ? loser : winner,
  };
}

async function removePrevious(prisma: PrismaClient): Promise<void> {
  const previous = await prisma.organization.findMany({
    where: { name: ORGANIZATION_NAME },
    select: { id: true },
  });
  for (const { id: organizationId } of previous) {
    console.log(`Removing the previous organization ${organizationId}…`);
    await prisma.$transaction([
      prisma.match.deleteMany({
        where: {
          OR: [
            {
              group: {
                phase: { category: { tournament: { organizationId } } },
              },
            },
            {
              knockoutBracket: {
                phase: { category: { tournament: { organizationId } } },
              },
            },
          ],
        },
      }),
      prisma.organization.delete({ where: { id: organizationId } }),
    ]);
  }
}

// The account of a previous run (organization already removed above): only
// ever an account with no other organization -- never someone's own account.
async function removePreviousAccount(prisma: PrismaClient): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { email: EMAIL },
    select: { id: true, _count: { select: { memberships: true } } },
  });
  if (!user) return;
  if (user._count.memberships > 0) {
    throw new Error(
      `${EMAIL} already belongs to another organization -- pick another SEED_ORGANIZER_EMAIL.`,
    );
  }
  await prisma.user.delete({ where: { id: user.id } });
}

async function drawClubs(
  prisma: PrismaClient,
  spec: TournamentSpec,
  random: () => number,
  count: number,
  taken: Set<string>,
) {
  const clubs = await prisma.fffClub.findMany({
    where: { department: spec.department, dissolvedAt: null },
    select: { code: true, name: true },
    orderBy: { code: 'asc' },
  });
  const pool = clubs.filter(
    (club) =>
      club.code !== spec.organizerCode &&
      !taken.has(club.code) &&
      !EXCLUDED.test(club.name) &&
      // A club's 2nd/3rd team ("Coeur Landes 2"): one team per club.
      !/\s\d$/.test(club.name) &&
      !BIG_TOWNS[spec.department]?.test(club.name),
  );
  if (pool.length < count) {
    throw new Error(
      `Only ${pool.length} clubs to draw from in department ${spec.department} (${count} needed).`,
    );
  }
  // One club per name: the directory has a few homonyms ("Coeur Landes"
  // under several n°), which the API would suffix with 2, 3...
  const names = new Set<string>();
  const picked: { code: string; name: string }[] = [];
  while (picked.length < count && pool.length > 0) {
    const [club] = pool.splice(Math.floor(random() * pool.length), 1);
    const key = club.name.toLowerCase();
    if (names.has(key)) continue;
    names.add(key);
    taken.add(club.code);
    picked.push(club);
  }
  if (picked.length < count) {
    throw new Error(`Not enough clubs in department ${spec.department}.`);
  }
  return picked;
}

// Perfect ties (same points, goals, head-to-head) wait for the organizer's
// pick before the knockout can be filled -- the first tied team goes ahead,
// in a pool and among the best Nth places across pools.
async function settleTies(
  prisma: PrismaClient,
  token: string,
  t: string,
  phaseId: string,
) {
  for (let round = 0; round < 10; round++) {
    let settled = false;
    const groups = await prisma.group.findMany({
      where: { phaseId },
      select: { id: true },
    });
    for (const group of groups) {
      const standings: any = await api(
        'GET',
        `${t}/groups/${group.id}/standings`,
        token,
      );
      for (const tie of standings.unresolvedTies ?? []) {
        await api('POST', `${t}/groups/${group.id}/tie-break-choice`, token, {
          teamId: tie.teams[0].id,
        });
        settled = true;
      }
    }
    const crossGroup: any[] = await api(
      'GET',
      `${t}/phases/${phaseId}/cross-group-qualification-rules/unresolved-ties`,
      token,
    );
    for (const rule of crossGroup) {
      for (const tie of rule.ties ?? []) {
        await api(
          'POST',
          `${t}/cross-group-qualification-rules/${rule.ruleId}/tie-break-choice`,
          token,
          { teamId: tie.teams[0].id },
        );
        settled = true;
      }
    }
    if (!settled) return;
  }
}

async function seedTournament(
  prisma: PrismaClient,
  token: string,
  base: string,
  footballId: string,
  spec: TournamentSpec,
  index: number,
) {
  console.log(`\n${spec.name} (${spec.town}, ${spec.date})`);
  const random = rng(1000 + index);
  const tournament: any = await api('POST', `${base}/tournaments`, token, {
    name: spec.name,
    sportId: footballId,
    startDate: spec.date,
    endDate: spec.date,
    format: spec.categories[0].format,
    organizerClubId: `fff:${spec.organizerCode}`,
  });
  const t = `${base}/tournaments/${tournament.id}`;

  const venue: any = await api('POST', `${t}/venues`, token, {
    name: 'Stade municipal',
    address: `Stade municipal, ${spec.postalCode} ${spec.town}, France`,
  });
  const fieldIds: string[] = [];
  for (let n = 1; n <= spec.fields; n++) {
    const field: any = await api(
      'POST',
      `${t}/venues/${venue.id}/fields`,
      token,
      { name: spec.fields === 1 ? 'Gymnase' : `Terrain ${n}` },
    );
    fieldIds.push(field.id);
  }

  // Different clubs in each category: a team name is unique within a
  // tournament (the API would turn a club's 2nd team into "<club> 2").
  const taken = new Set<string>();
  const strength = new Map<string, number>();
  for (const category of spec.categories) {
    const created: any = await api('POST', `${t}/categories`, token, {
      name: category.name,
    });
    const clubs = await drawClubs(prisma, spec, random, category.teams, taken);
    for (const club of clubs) {
      const team: any = await api('POST', `${t}/teams`, token, {
        name: club.name,
        categoryId: created.id,
        externalClubId: `fff:${club.code}`,
      });
      strength.set(team.id, 40 + Math.floor(random() * 50));
    }
    const { format, ...rest } = category.preset;
    const preset: Record<string, unknown> = {
      format,
      teamCount: category.teams,
      matchDurationMinutes: category.matchMinutes,
      breakDurationMinutes: 3,
    };
    if (category.preset.format === 'POOLS_AND_KNOCKOUT') {
      const p = category.preset;
      preset.poolCount = p.poolCount;
      preset.tiers = [
        {
          name: 'Phase finale',
          qualifiersPerPool: p.qualifiersPerPool,
          hasRankingMatch: p.hasRankingMatch ?? false,
          fullPlacement: p.fullPlacement ?? false,
        },
      ];
      if (p.bestOfPosition) preset.bestOfPosition = p.bestOfPosition;
    } else {
      Object.assign(preset, rest);
    }
    await api(
      'POST',
      `${t}/categories/${created.id}/structure-presets`,
      token,
      preset,
    );
  }

  // Theme and its matching header straight in the database: the API only
  // lets a premium tournament change its theme, and most of these stay in
  // the free tier.
  await prisma.tournament.update({
    where: { id: tournament.id },
    data: {
      theme: spec.theme,
      headerBackgroundUrl: `/header-backgrounds/${THEME_HEADER[spec.theme]}.jpg`,
    },
  });

  console.log('  calendar…');
  await api('POST', `${t}/schedule/generate-all`, token, {
    fieldIds,
    startDateTime: nineAmParis(spec.date),
    breakBetweenPhasesMinutes: 15,
  });

  if (spec.played) {
    console.log('  results…');
    // Pools first, then each knockout round as its teams become known.
    for (let pass = 0; pass < 20; pass++) {
      const pending = await prisma.match.findMany({
        where: {
          status: { in: ['SCHEDULED', 'LIVE'] },
          homeTeamId: { not: null },
          awayTeamId: { not: null },
          OR: [
            { group: { phase: { category: { tournamentId: tournament.id } } } },
            {
              knockoutBracket: {
                phase: { category: { tournamentId: tournament.id } },
              },
            },
          ],
        },
        include: { timeSlot: { select: { startTime: true } } },
      });
      if (pending.length === 0) {
        // Pools all played: validating the pool phase is what sends the
        // qualified teams to the knockout (as the organizer's « Valider »).
        const phases = await prisma.competitionPhase.findMany({
          where: {
            category: { tournamentId: tournament.id },
            type: 'GROUP_STAGE',
            isSeedPhase: false,
            scoresValidatedAt: null,
            // Only a phase that feeds a knockout has anything to validate.
            groups: { some: { qualificationRules: { some: {} } } },
          },
          select: { id: true },
        });
        if (phases.length === 0) break;
        for (const phase of phases) {
          await api('POST', `${t}/phases/${phase.id}/scores/validate`, token);
          await settleTies(prisma, token, t, phase.id);
        }
        continue;
      }
      pending.sort(
        (a, b) =>
          (a.timeSlot?.startTime.getTime() ?? 0) -
          (b.timeSlot?.startTime.getTime() ?? 0),
      );
      for (const match of pending) {
        const score = resultFor(
          random,
          strength.get(match.homeTeamId!) ?? 60,
          strength.get(match.awayTeamId!) ?? 60,
          match.knockoutBracketId !== null,
        );
        await api('PUT', `${t}/matches/${match.id}/score`, token, score);
        await api('POST', `${t}/matches/${match.id}/score/validate`, token);
      }
    }
    const left = await prisma.match.count({
      where: {
        status: { in: ['SCHEDULED', 'LIVE'] },
        OR: [
          { group: { phase: { category: { tournamentId: tournament.id } } } },
          {
            knockoutBracket: {
              phase: { category: { tournamentId: tournament.id } },
            },
          },
        ],
      },
    });
    if (left > 0) {
      throw new Error(`${left} match(es) still unplayed in ${spec.name}.`);
    }
  }

  console.log('  publication…');
  const published: any = await api('POST', `${t}/publish`, token);
  if (published?.status === 'PENDING_PAYMENT') {
    // Past the free tier: paid without Stripe (same shortcut as the padel
    // example), then published.
    const order = await prisma.tournamentPublicationOrder.findFirst({
      where: { tournamentId: tournament.id },
      orderBy: { createdAt: 'desc' },
    });
    if (!order) throw new Error('Expected a publication order.');
    await prisma.tournamentPublicationOrder.update({
      where: { id: order.id },
      data: { status: 'PAID', paidAt: new Date() },
    });
    await api('POST', `${t}/publish`, token);
  }
  console.log(`  -> /${tournament.slug}`);
}

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });
  try {
    const organizers = await prisma.fffClub.count({
      where: { code: { in: TOURNAMENTS.map((t) => t.organizerCode) } },
    });
    if (organizers !== TOURNAMENTS.length) {
      throw new Error(
        `The club directory lacks organizers (${organizers}/${TOURNAMENTS.length}) -- import it first.`,
      );
    }
    await removePrevious(prisma);
    await removePreviousAccount(prisma);

    const email = EMAIL;
    const password = PASSWORD;
    console.log(`Registering ${ORGANIZATION_NAME}…`);
    await api('POST', '/auth/register', null, {
      email,
      password,
      organizationName: ORGANIZATION_NAME,
      firstName: 'Tournois',
      lastName: 'Foot',
    });
    await prisma.user.update({
      where: { email },
      data: { emailVerifiedAt: new Date() },
    });
    const login: any = await api('POST', '/auth/login', null, {
      email,
      password,
    });
    const token: string = login.accessToken;
    const me: any = await api('GET', '/auth/me', token);
    const base = `/organizations/${me.organizations[0].id}`;
    const sports: any[] = await api('GET', '/sports', token);
    const football = sports.find((s) => s.name === 'Football');
    if (!football) throw new Error('Sport not found: Football');

    for (const [index, spec] of TOURNAMENTS.entries()) {
      await seedTournament(prisma, token, base, football.id, spec, index);
    }
    console.log(`\n${TOURNAMENTS.length} tournois créés. Compte : ${email}`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(
    '\nÉchec du seed :',
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
