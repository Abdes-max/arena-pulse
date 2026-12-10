import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import {
  ClubDirectoryService,
  toGouvSuggestions,
} from './club-directory.service';

const config = {
  get: (_key: string, fallback?: string) => fallback,
} as unknown as ConfigService;

const SEPTEMES = {
  code: '553079',
  name: 'FC Septemes Consolat',
  shortName: null,
  city: 'Septemes Les Vallons',
  postalCode: '13240',
  department: '13',
};

describe('toGouvSuggestions', () => {
  it('puts football-looking names first and keeps the register order otherwise', () => {
    const results = toGouvSuggestions([
      { siren: '111111111', nom_complet: 'AIX TENNIS CLUB' },
      {
        siren: '453133209',
        nom_complet: 'AIX UNIVERSITE CLUB FOOTBALL (AUCF)',
        siege: { libelle_commune: 'AIX-EN-PROVENCE', code_postal: '13100' },
      },
      { siren: '222222222', nom_complet: 'AIX NATATION' },
    ]);
    expect(results.map((r) => r.externalId)).toEqual([
      'siren:453133209',
      'siren:111111111',
      'siren:222222222',
    ]);
    expect(results[0]).toEqual({
      source: 'siren',
      externalId: 'siren:453133209',
      name: 'AIX UNIVERSITE CLUB FOOTBALL (AUCF)',
      city: 'AIX-EN-PROVENCE',
      postalCode: '13100',
      department: null,
      logoUrl: null,
    });
  });

  it('drops duplicates and entries without a valid SIREN or name', () => {
    expect(
      toGouvSuggestions([
        { siren: '453133209', nom_complet: 'AUCF' },
        { siren: '453133209', nom_complet: 'AUCF' },
        { siren: '12', nom_complet: 'X' },
        { siren: '333333333' },
      ]),
    ).toHaveLength(1);
  });
});

describe('ClubDirectoryService', () => {
  let prisma: {
    fffClub: { count: jest.Mock; findMany: jest.Mock; findUnique: jest.Mock };
    sportClub: {
      count: jest.Mock;
      findMany: jest.Mock;
      findUnique: jest.Mock;
    };
  };
  let fetchMock: jest.SpyInstance;
  let service: ClubDirectoryService;

  beforeEach(() => {
    prisma = {
      fffClub: { count: jest.fn(), findMany: jest.fn(), findUnique: jest.fn() },
      sportClub: {
        count: jest.fn(),
        findMany: jest.fn(),
        findUnique: jest.fn(),
      },
    };
    fetchMock = jest.spyOn(global, 'fetch');
    service = new ClubDirectoryService(
      prisma as unknown as PrismaService,
      config,
    );
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  it('resolves a list of club links to names in one query per directory', async () => {
    prisma.fffClub.findMany.mockResolvedValue([
      { code: SEPTEMES.code, name: SEPTEMES.name },
    ]);
    prisma.sportClub.findMany.mockResolvedValue([
      { sport: 'rugby', slug: 'us-valreas', name: 'U S Valreassienne Rugby' },
    ]);

    const names = await service.namesForExternalIds([
      `fff:${SEPTEMES.code}`,
      'club:rugby:us-valreas',
      'club:rugby:us-valreas',
      'fff:999999',
      'siren:453133209',
    ]);

    expect(names).toEqual(
      new Map([
        [`fff:${SEPTEMES.code}`, SEPTEMES.name],
        ['club:rugby:us-valreas', 'U S Valreassienne Rugby'],
      ]),
    );
    expect(prisma.fffClub.findMany).toHaveBeenCalledWith({
      where: { code: { in: [SEPTEMES.code, '999999'] } },
      select: { code: true, name: true },
    });
    expect(prisma.sportClub.findMany).toHaveBeenCalledWith({
      where: { OR: [{ sport: 'rugby', slug: 'us-valreas' }] },
      select: { sport: true, slug: true, name: true },
    });
  });

  it('makes no query when no link comes from a directory', async () => {
    await expect(
      service.namesForExternalIds(['siren:453133209']),
    ).resolves.toEqual(new Map());
    expect(prisma.fffClub.findMany).not.toHaveBeenCalled();
    expect(prisma.sportClub.findMany).not.toHaveBeenCalled();
  });

  it('does not search for fewer than 3 characters', async () => {
    await expect(service.search('fc')).resolves.toEqual([]);
    expect(prisma.fffClub.count).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('searches the FFF directory word by word once it is loaded, with the crest', async () => {
    prisma.fffClub.count.mockResolvedValue(14000);
    prisma.fffClub.findMany.mockResolvedValue([SEPTEMES]);

    const results = await service.search('consolat  septemes');

    expect(results).toEqual([
      {
        source: 'fff',
        externalId: 'fff:553079',
        name: 'FC Septemes Consolat',
        city: 'Septemes Les Vallons',
        postalCode: '13240',
        department: '13',
        logoUrl: '/api/v1/club-directory/logos/553079',
      },
    ]);
    const [[args]] = prisma.fffClub.findMany.mock.calls as [
      [{ where: { AND: unknown[] } }],
    ];
    const where = args.where;
    expect(where.AND).toHaveLength(2);
    expect(prisma.fffClub.count).toHaveBeenCalledWith({
      where: { dissolvedAt: null },
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('falls back to the company register while the directory is empty, then serves from cache', async () => {
    prisma.fffClub.count.mockResolvedValue(0);
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          results: [
            { siren: '453133209', nom_complet: 'AIX UNIVERSITE CLUB FOOTBALL' },
          ],
        }),
        { status: 200 },
      ),
    );

    const first = await service.search('aix football');
    const second = await service.search('Aix Football ');

    expect(first).toHaveLength(1);
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl] = fetchMock.mock.calls[0] as [string];
    expect(calledUrl).toContain('q=aix%20football&activite_principale=93.12Z');
  });

  it('reports an unavailable register as a 502', async () => {
    prisma.fffClub.count.mockResolvedValue(0);
    fetchMock.mockRejectedValue(new Error('network down'));

    await expect(service.search('aix football')).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });

  it('has a crest only for FFF clubs', async () => {
    await expect(
      service.crestForExternalId('siren:453133209'),
    ).resolves.toBeNull();
    await expect(service.crestForExternalId('fff:../x')).resolves.toBeNull();
    expect(prisma.fffClub.findUnique).not.toHaveBeenCalled();
  });

  it('serves crests only for clubs of the directory, never as an open proxy', async () => {
    prisma.fffClub.findUnique.mockResolvedValue(null);

    await expect(service.crest('../../etc')).resolves.toBeNull();
    await expect(service.crest('99999999')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prisma.fffClub.findUnique).toHaveBeenCalledWith({
      where: { code: '99999999' },
    });
  });

  it('searches the other sports in SportClub, crest only when the club has one', async () => {
    prisma.sportClub.count.mockResolvedValue(900);
    prisma.sportClub.findMany.mockResolvedValue([
      {
        slug: 'allauch-handball',
        name: 'Allauch Handball',
        department: '13',
        logoSource: 'https://s3.pub2.infomaniak.cloud/x/logo.jpg',
      },
      { slug: 'hbc-aix', name: 'HBC Aix', department: '13', logoSource: null },
    ]);

    const results = await service.search('handball', 'handball');

    expect(results.map((r) => [r.externalId, r.logoUrl])).toEqual([
      [
        'club:handball:allauch-handball',
        '/api/v1/club-directory/logos/handball/allauch-handball',
      ],
      ['club:handball:hbc-aix', null],
    ]);
    expect(prisma.sportClub.count).toHaveBeenCalledWith({
      where: { sport: 'handball', dissolvedAt: null },
    });
    expect(prisma.fffClub.count).not.toHaveBeenCalled();
  });

  it('rejects a sport without a directory', async () => {
    await expect(service.search('padel club', 'padel')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('only fetches SportClub crests stored on SportCorico media', async () => {
    prisma.sportClub.findUnique.mockResolvedValue({
      logoSource: 'https://evil.example/logo.png',
    });

    await expect(
      service.crestForExternalId('club:rugby:rc-aix'),
    ).resolves.toBeNull();
    await expect(service.sportClubCrest('football', 'x')).resolves.toBeNull();
    await expect(service.sportClubCrest('rugby', '../etc')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prisma.sportClub.findUnique).toHaveBeenCalledTimes(1);
  });
});
