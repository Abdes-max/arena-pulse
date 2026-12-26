import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Stripe from 'stripe';
import {
  PublicTheme,
  TournamentPublicationOrderStatus,
  TournamentStatus,
} from '../../generated/prisma/client';
import type { MailService } from '../mail/mail.service';
import type { OrganizationsService } from '../organizations/organizations.service';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../payments/stripe.service';
import {
  IAP_PRODUCT_IDS,
  RevenueCatService,
} from '../payments/revenuecat.service';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ClubDirectoryService } from '../club-directory/club-directory.service';
import { TournamentsService } from './tournaments.service';

type PrismaMock = {
  sport: { findUnique: jest.Mock };
  tournament: {
    create: jest.Mock;
    findMany: jest.Mock;
    findUnique: jest.Mock;
    update: jest.Mock;
    count: jest.Mock;
  };
  category: { findMany: jest.Mock; create: jest.Mock; count: jest.Mock };
  competitionPhase: {
    count: jest.Mock;
    findMany: jest.Mock;
    deleteMany?: jest.Mock;
  };
  match: { count: jest.Mock; findFirst?: jest.Mock };
  timeSlot: { findMany: jest.Mock };
  team: { count: jest.Mock };
  division: { create: jest.Mock };
  tournamentAdministrator: { findMany: jest.Mock; create: jest.Mock };
  tournamentAdministratorPermission: { create: jest.Mock };
  tournamentPublicationOrder: {
    findFirst: jest.Mock;
    findMany: jest.Mock;
    findUnique: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    aggregate: jest.Mock;
  };
  $transaction: jest.Mock;
};

function createPrismaMock(): PrismaMock {
  const prisma: PrismaMock = {
    sport: { findUnique: jest.fn() },
    tournament: {
      create: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
      count: jest.fn(),
    },
    // Defaults model a tournament that's already structured with a
    // generated calendar (one non-separated category, one real GROUP_STAGE
    // phase, one match) -- i.e. assertReadyToPublish() passes by default, so every
    // existing publish()-related test below (written before that gate
    // existed) keeps working unchanged. Tests specifically about the gate
    // itself override these.
    category: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'category-1',
          divisions: [],
          tournament: { divisionsAsSeparateCompetitions: false },
        },
      ]),
      create: jest.fn(),
      count: jest.fn(),
    },
    competitionPhase: {
      count: jest.fn().mockResolvedValue(1),
      findMany: jest
        .fn()
        .mockResolvedValue([{ id: 'phase-1', type: 'GROUP_STAGE' }]),
    },
    match: { count: jest.fn().mockResolvedValue(1) },
    // Default: no matches scheduled at all -- listPublished()'s
    // lastMatchEndTimes() then contributes nothing, same as before this
    // field existed, for every test below that doesn't care about it.
    timeSlot: { findMany: jest.fn().mockResolvedValue([]) },
    team: { count: jest.fn() },
    division: { create: jest.fn() },
    tournamentAdministrator: { findMany: jest.fn(), create: jest.fn() },
    tournamentAdministratorPermission: { create: jest.fn() },
    tournamentPublicationOrder: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      // Default: no publication order has ever been paid for this
      // tournament -- highestPaidPublicationFeeCents() falls back to 0.
      // Individual tests below override this to simulate a prior payment.
      aggregate: jest.fn().mockResolvedValue({ _sum: { tierCents: null } }),
    },
    $transaction: jest.fn(async (arg: unknown) => {
      if (typeof arg === 'function') {
        return (arg as (tx: PrismaMock) => unknown)(prisma);
      }
      return Promise.all(arg as Promise<unknown>[]);
    }),
  };
  return prisma;
}

function createConfigServiceMock(
  overrides: Record<string, string> = {},
): ConfigService {
  return {
    get: jest.fn((key: string, defaultValue?: string) =>
      Object.prototype.hasOwnProperty.call(overrides, key)
        ? overrides[key]
        : defaultValue,
    ),
  } as unknown as ConfigService;
}

// Deliberately untyped (not `: StripeService`) so its jest.fn() members stay
// plain mocks rather than class methods -- matches PrismaMock above, and
// avoids eslint's unbound-method rule firing on `expect(stripeService.x)...`.
function createStripeServiceMock() {
  return {
    createCheckoutSession: jest.fn().mockResolvedValue({
      id: 'cs_test_publish_123',
      url: 'https://checkout.stripe.example/cs_test_publish_123',
    }),
    constructWebhookEvent: jest.fn(),
    retrieveCheckoutSession: jest.fn(),
    retrieveChargeReceiptUrl: jest.fn().mockResolvedValue(null),
  };
}

// Same untyped-mock rationale as createStripeServiceMock above.
function createRevenueCatServiceMock() {
  return {
    parseWebhookEvent: jest.fn(),
    fetchSubscriber: jest.fn(),
    fetchSubscriberUntil: jest.fn(),
  };
}

// Same untyped-mock rationale as createStripeServiceMock above.
function createOrganizationsServiceMock() {
  return {
    hasActiveSubscription: jest.fn().mockResolvedValue(false),
    launchPromoCoversTournament: jest.fn().mockResolvedValue(false),
    welcomeOffersRemaining: jest.fn().mockResolvedValue(0),
    consumeWelcomeOffer: jest.fn().mockResolvedValue(false),
    getAdminEmails: jest.fn().mockResolvedValue([]),
    assertNotSuspended: jest.fn().mockResolvedValue(undefined),
  };
}

// Same untyped-mock rationale as createStripeServiceMock above.
function createMailServiceMock() {
  return {
    sendPublicationReceiptEmail: jest.fn().mockResolvedValue(undefined),
  };
}

const SPORT = { id: 'sport-1', name: 'Football' };

function tournamentFixture(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'tournament-1',
    organizationId: 'org-1',
    sportId: SPORT.id,
    sport: SPORT,
    name: 'Coupe de printemps',
    status: TournamentStatus.DRAFT,
    startDate: null,
    endDate: null,
    isOnline: false,
    archivedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('TournamentsService', () => {
  let prisma: PrismaMock;
  let stripeService: ReturnType<typeof createStripeServiceMock>;
  let revenueCatService: ReturnType<typeof createRevenueCatServiceMock>;
  let organizationsService: ReturnType<typeof createOrganizationsServiceMock>;
  let mailService: ReturnType<typeof createMailServiceMock>;
  let service: TournamentsService;

  beforeEach(() => {
    prisma = createPrismaMock();
    stripeService = createStripeServiceMock();
    revenueCatService = createRevenueCatServiceMock();
    organizationsService = createOrganizationsServiceMock();
    mailService = createMailServiceMock();
    // Zero-cents defaults, matching production until the project owner sets
    // real fees -- individual publish-pricing tests below override this.
    service = new TournamentsService(
      prisma as unknown as PrismaService,
      stripeService as unknown as StripeService,
      revenueCatService as unknown as RevenueCatService,
      createConfigServiceMock(),
      organizationsService as unknown as OrganizationsService,
      mailService as unknown as MailService,
    );
  });

  describe('create', () => {
    it('rejects an unknown sport', async () => {
      prisma.sport.findUnique.mockResolvedValue(null);

      await expect(
        service.create('org-1', { name: 'Coupe', sportId: 'unknown-sport' }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.tournament.create).not.toHaveBeenCalled();
    });

    it('creates a DRAFT tournament for a known sport', async () => {
      prisma.sport.findUnique.mockResolvedValue(SPORT);
      prisma.tournament.create.mockResolvedValue(tournamentFixture());

      const result = await service.create('org-1', {
        name: 'Coupe de printemps',
        sportId: SPORT.id,
      });

      expect(result.status).toBe(TournamentStatus.DRAFT);
      expect(result.sportName).toBe('Football');
      const calls = prisma.tournament.create.mock.calls as {
        data: { slug: string };
      }[][];
      expect(calls[0][0].data.slug).toMatch(/^coupe-de-printemps-[0-9a-f]{8}$/);
    });

    it('starts with the header that matches the theme', async () => {
      prisma.sport.findUnique.mockResolvedValue(SPORT);
      prisma.tournament.create.mockResolvedValue(tournamentFixture());

      await service.create('org-1', { name: 'Coupe', sportId: SPORT.id });

      const calls = prisma.tournament.create.mock.calls as {
        data: { headerBackgroundUrl: string };
      }[][];
      expect(calls[0][0].data.headerBackgroundUrl).toBe(
        '/header-backgrounds/bleu.jpg',
      );
    });

    it("imports the organizing club's crest as the tournament logo, on every plan", async () => {
      const uploadsDir = mkdtempSync(join(tmpdir(), 'tournament-crest-'));
      const clubDirectory = {
        crestForExternalId: jest.fn().mockResolvedValue({
          data: Buffer.from([
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1,
          ]),
          contentType: 'image/png',
        }),
      };
      const clubService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        revenueCatService as unknown as RevenueCatService,
        createConfigServiceMock({ UPLOADS_DIR: uploadsDir }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
        undefined,
        clubDirectory as unknown as ClubDirectoryService,
      );
      prisma.sport.findUnique.mockResolvedValue(SPORT);
      prisma.tournament.create.mockResolvedValue(
        tournamentFixture({
          organizerClubId: 'club:handball:allauch-handball',
        }),
      );
      prisma.tournament.update.mockResolvedValue(tournamentFixture());

      const result = await clubService.create('org-1', {
        name: 'Coupe',
        sportId: SPORT.id,
        organizerClubId: 'club:handball:allauch-handball',
      });

      expect(clubDirectory.crestForExternalId).toHaveBeenCalledWith(
        'club:handball:allauch-handball',
      );
      expect(result.logoUrl).toMatch(/^\/uploads\/tournament-logos\//);
      expect(organizationsService.hasActiveSubscription).not.toHaveBeenCalled();
      rmSync(uploadsDir, { recursive: true, force: true });
    });

    it('allows the default theme even without a subscription -- a brand-new tournament always has 0 teams', async () => {
      prisma.sport.findUnique.mockResolvedValue(SPORT);
      prisma.tournament.create.mockResolvedValue(tournamentFixture());

      await expect(
        service.create('org-1', {
          name: 'Coupe',
          sportId: SPORT.id,
          theme: PublicTheme.INK_SIGNAL,
        }),
      ).resolves.toBeDefined();
    });

    it('rejects a non-default theme without an active subscription', async () => {
      prisma.sport.findUnique.mockResolvedValue(SPORT);
      organizationsService.hasActiveSubscription.mockResolvedValue(false);

      await expect(
        service.create('org-1', {
          name: 'Coupe',
          sportId: SPORT.id,
          theme: PublicTheme.PULSE_EMBER,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.tournament.create).not.toHaveBeenCalled();
    });

    it('allows a non-default theme with an active annual subscription', async () => {
      prisma.sport.findUnique.mockResolvedValue(SPORT);
      organizationsService.hasActiveSubscription.mockResolvedValue(true);
      prisma.tournament.create.mockResolvedValue(
        tournamentFixture({ theme: PublicTheme.PULSE_EMBER }),
      );

      await expect(
        service.create('org-1', {
          name: 'Coupe',
          sportId: SPORT.id,
          theme: PublicTheme.PULSE_EMBER,
        }),
      ).resolves.toBeDefined();
    });
  });

  describe('publicationQuote', () => {
    const paidService = () =>
      new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        revenueCatService as unknown as RevenueCatService,
        createConfigServiceMock({
          TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '1500',
        }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
      );

    it('quotes the gap to pay once teams were added past the paid tier', async () => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.team.count.mockResolvedValue(12);
      organizationsService.hasActiveSubscription.mockResolvedValue(false);
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 0 },
      });

      await expect(
        paidService().publicationQuote('org-1', 'tournament-1'),
      ).resolves.toEqual({
        teamsCount: 12,
        amountCents: 1500,
        currency: 'eur',
      });
      expect(prisma.tournamentPublicationOrder.create).not.toHaveBeenCalled();
    });

    it('quotes nothing when the paid tier still covers the teams', async () => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.team.count.mockResolvedValue(12);
      organizationsService.hasActiveSubscription.mockResolvedValue(false);
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 1500 },
      });

      const quote = await paidService().publicationQuote(
        'org-1',
        'tournament-1',
      );
      expect(quote.amountCents).toBe(0);
    });
  });

  describe('setHeaderBackgroundPreset', () => {
    it('stores the preset image path, without the premium gate', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ headerBackgroundUrl: null }),
      );
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({
          headerBackgroundUrl: '/header-backgrounds/violet.jpg',
        }),
      );

      const result = await service.setHeaderBackgroundPreset(
        'org-1',
        'tournament-1',
        'violet',
      );

      expect(prisma.tournament.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { headerBackgroundUrl: '/header-backgrounds/violet.jpg' },
        }),
      );
      expect(result.headerBackgroundUrl).toBe('/header-backgrounds/violet.jpg');
      expect(organizationsService.hasActiveSubscription).not.toHaveBeenCalled();
    });

    it('rejects a change on an archived tournament', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.ARCHIVED }),
      );

      await expect(
        service.setHeaderBackgroundPreset('org-1', 'tournament-1', 'bleu'),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.tournament.update).not.toHaveBeenCalled();
    });
  });

  describe('update / editability', () => {
    it('rejects any update on an archived tournament', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.ARCHIVED }),
      );

      await expect(
        service.update('org-1', 'tournament-1', { name: 'Nouveau nom' }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.tournament.update).not.toHaveBeenCalled();
    });

    it('rejects access to a tournament from another organization', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ organizationId: 'org-2' }),
      );

      await expect(
        service.getDetail('org-1', 'tournament-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('rejects changing to a non-default theme while locked (under the free team-count threshold, no subscription)', async () => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.team.count.mockResolvedValue(2);
      organizationsService.hasActiveSubscription.mockResolvedValue(false);

      await expect(
        service.update('org-1', 'tournament-1', {
          theme: PublicTheme.NEON_COURT,
        }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.tournament.update).not.toHaveBeenCalled();
    });

    it('allows reverting to the default theme even while locked', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ theme: PublicTheme.NEON_COURT }),
      );
      prisma.team.count.mockResolvedValue(2);
      organizationsService.hasActiveSubscription.mockResolvedValue(false);
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({ theme: PublicTheme.INK_SIGNAL }),
      );

      await expect(
        service.update('org-1', 'tournament-1', {
          theme: PublicTheme.INK_SIGNAL,
        }),
      ).resolves.toBeDefined();
    });

    it('allows a non-default theme once unlocked by team count', async () => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.team.count.mockResolvedValue(9);
      organizationsService.hasActiveSubscription.mockResolvedValue(false);
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({ theme: PublicTheme.PULSE_EMBER }),
      );

      await expect(
        service.update('org-1', 'tournament-1', {
          theme: PublicTheme.PULSE_EMBER,
        }),
      ).resolves.toBeDefined();
    });
  });

  describe('update / divisionsAsSeparateCompetitions', () => {
    beforeEach(() => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.category.findMany.mockResolvedValue([{ id: 'category-1' }]);
      prisma.competitionPhase.deleteMany = jest
        .fn()
        .mockResolvedValue({ count: 2 });
      prisma.tournament.update.mockResolvedValue(tournamentFixture());
    });

    it('removes the divided categories’ structure once the calendar is empty', async () => {
      prisma.match.findFirst = jest.fn().mockResolvedValue(null);

      await service.update('org-1', 'tournament-1', {
        divisionsAsSeparateCompetitions: true,
      });

      expect(prisma.competitionPhase.deleteMany).toHaveBeenCalledWith({
        where: { categoryId: { in: ['category-1'] } },
      });
      expect(prisma.tournament.update).toHaveBeenCalled();
    });

    it('is refused while a match of theirs is still on the calendar', async () => {
      prisma.match.findFirst = jest.fn().mockResolvedValue({ id: 'match-1' });

      await expect(
        service.update('org-1', 'tournament-1', {
          divisionsAsSeparateCompetitions: true,
        }),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.competitionPhase.deleteMany).not.toHaveBeenCalled();
      expect(prisma.tournament.update).not.toHaveBeenCalled();
    });
  });

  describe('hasPremiumFeatures / assertPremiumFeaturesUnlocked', () => {
    it('is locked at exactly the free-tier max team count with no active subscription', async () => {
      prisma.team.count.mockResolvedValue(8);
      organizationsService.hasActiveSubscription.mockResolvedValue(false);

      await expect(
        service.hasPremiumFeatures('org-1', 'tournament-1'),
      ).resolves.toBe(false);
    });

    it('unlocks once team count exceeds the free-tier max', async () => {
      prisma.team.count.mockResolvedValue(9);
      organizationsService.hasActiveSubscription.mockResolvedValue(false);

      await expect(
        service.hasPremiumFeatures('org-1', 'tournament-1'),
      ).resolves.toBe(true);
    });

    it('unlocks regardless of team count once the organization holds an active subscription', async () => {
      prisma.team.count.mockResolvedValue(0);
      organizationsService.hasActiveSubscription.mockResolvedValue(true);

      await expect(
        service.hasPremiumFeatures('org-1', 'tournament-1'),
      ).resolves.toBe(true);
    });

    it('assertPremiumFeaturesUnlocked throws ForbiddenException while locked', async () => {
      prisma.team.count.mockResolvedValue(3);
      organizationsService.hasActiveSubscription.mockResolvedValue(false);

      await expect(
        service.assertPremiumFeaturesUnlocked('org-1', 'tournament-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });

    it('assertPremiumFeaturesUnlocked resolves silently once unlocked', async () => {
      prisma.team.count.mockResolvedValue(20);
      organizationsService.hasActiveSubscription.mockResolvedValue(false);

      await expect(
        service.assertPremiumFeaturesUnlocked('org-1', 'tournament-1'),
      ).resolves.toBeUndefined();
    });

    it('unlocks regardless of team count when a paid tier was bought, even if a coupon discounted amountCents to 0', async () => {
      prisma.team.count.mockResolvedValue(3); // below the free max
      organizationsService.hasActiveSubscription.mockResolvedValue(false);
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 1900 }, // the tier was genuinely purchased...
      });

      await expect(
        service.hasPremiumFeatures('org-1', 'tournament-1'),
      ).resolves.toBe(true); // ...regardless of what amountCents ended up being
    });

    it('stays locked for a genuinely free tournament (tierCents 0) even though a PAID order row exists', async () => {
      prisma.team.count.mockResolvedValue(3);
      organizationsService.hasActiveSubscription.mockResolvedValue(false);
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 0 },
      });

      await expect(
        service.hasPremiumFeatures('org-1', 'tournament-1'),
      ).resolves.toBe(false);
    });
  });

  describe('assertTeamAdditionAllowed', () => {
    it('is a no-op for a tournament that is not published', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.DRAFT }),
      );

      await expect(
        service.assertTeamAdditionAllowed('org-1', 'tournament-1'),
      ).resolves.toBeUndefined();
      expect(prisma.team.count).not.toHaveBeenCalled();
    });

    it('is a no-op when the organization holds an active subscription, regardless of team count', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      organizationsService.hasActiveSubscription.mockResolvedValue(true);

      await expect(
        service.assertTeamAdditionAllowed('org-1', 'tournament-1'),
      ).resolves.toBeUndefined();
      expect(prisma.team.count).not.toHaveBeenCalled();
    });

    it('allows adding a team that stays within the already-paid tier', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 0 },
      });
      prisma.team.count.mockResolvedValue(3); // 3 -> 4, still free tier

      await expect(
        service.assertTeamAdditionAllowed('org-1', 'tournament-1'),
      ).resolves.toBeUndefined();
    });

    it('does not falsely block when the already-paid tier was discounted to 0 via coupon', async () => {
      const paidService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        createRevenueCatServiceMock() as unknown as RevenueCatService,
        createConfigServiceMock({
          TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '2500',
          TOURNAMENT_PUBLICATION_TIER_HIGH_PRICE_CENTS: '8000',
        }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
      );
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      organizationsService.hasActiveSubscription.mockResolvedValue(false);
      // tierCents still reflects the full STANDARD tier that was genuinely
      // purchased, even though the order's own amountCents was discounted
      // to 0 by a 100%-off coupon -- assertTeamAdditionAllowed must key off
      // tierCents, not amountCents, or this would wrongly throw.
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 2500 },
      });
      prisma.team.count.mockResolvedValue(10); // still within STANDARD's range

      await expect(
        paidService.assertTeamAdditionAllowed('org-1', 'tournament-1'),
      ).resolves.toBeUndefined();
    });

    it('blocks with a structured PUBLICATION_TIER_EXCEEDED error when the addition crosses into an unpaid tier', async () => {
      const paidService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        createRevenueCatServiceMock() as unknown as RevenueCatService,
        createConfigServiceMock({
          TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '2500',
          TOURNAMENT_PUBLICATION_TIER_HIGH_PRICE_CENTS: '8000',
        }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
      );
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 0 },
      });
      prisma.team.count.mockResolvedValue(8); // 8 -> 9, crosses into the mid tier

      const rejection = paidService.assertTeamAdditionAllowed(
        'org-1',
        'tournament-1',
      );
      await expect(rejection).rejects.toBeInstanceOf(ForbiddenException);
      await rejection.catch((error: ForbiddenException) => {
        expect(error.getResponse()).toMatchObject({
          code: 'PUBLICATION_TIER_EXCEEDED',
          currentTier: 'FREE',
          requiredTier: 'STANDARD',
          upgradeAmountCents: 2500,
          currency: 'eur',
        });
      });
    });
  });

  describe('payForTeamAdditionTier', () => {
    it("prices against teamsCount + additionalTeams, not the tournament's current (still too low) team count", async () => {
      const paidService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        createRevenueCatServiceMock() as unknown as RevenueCatService,
        createConfigServiceMock({
          TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '2500',
        }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
      );
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 0 },
      });
      prisma.category.count.mockResolvedValue(1);
      prisma.team.count.mockResolvedValue(8); // still 8 -- the blocked 9th team was never created
      prisma.tournamentPublicationOrder.create.mockResolvedValue({
        id: 'order-upgrade-1',
      });

      const result = await paidService.payForTeamAdditionTier(
        'org-1',
        'tournament-1',
        1,
      );

      // Prices for 8 + 1 = 9 teams (the mid tier), not for the stored 8
      // (still the free tier) -- this is the whole point of the method.
      expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({ amountCents: 2500 }),
      );
      expect(result).toEqual({
        status: 'PENDING_PAYMENT',
        checkoutUrl: 'https://checkout.stripe.example/cs_test_publish_123',
        iapProductId: 'tournament_publication_standard',
      });
    });

    it('returns PUBLISHED without charging when the prospective tier is already covered', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 0 },
      });
      prisma.team.count.mockResolvedValue(3);

      const result = await service.payForTeamAdditionTier(
        'org-1',
        'tournament-1',
        1,
      );

      expect(result).toEqual({ status: 'PUBLISHED' });
      expect(prisma.tournamentPublicationOrder.create).not.toHaveBeenCalled();
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
    });
  });

  describe('payForTournamentTier', () => {
    it('pays the flat tier price directly (not derived from team count) and starts a checkout', async () => {
      const paidService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        createRevenueCatServiceMock() as unknown as RevenueCatService,
        createConfigServiceMock({
          TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '2500',
          TOURNAMENT_PUBLICATION_TIER_HIGH_PRICE_CENTS: '8000',
        }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
      );
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: null },
      });
      prisma.category.count.mockResolvedValue(1);
      prisma.team.count.mockResolvedValue(3); // deliberately irrelevant here
      prisma.tournamentPublicationOrder.create.mockResolvedValue({
        id: 'order-plan-1',
      });

      const result = await paidService.payForTournamentTier(
        'org-1',
        'tournament-1',
        'LARGE',
      );

      expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({ amountCents: 8000 }),
      );
      expect(result).toEqual({
        status: 'PENDING_PAYMENT',
        checkoutUrl: 'https://checkout.stripe.example/cs_test_publish_123',
        iapProductId: 'tournament_publication_large',
      });
    });

    it('only charges the gap when a lower tier was already paid', async () => {
      const paidService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        createRevenueCatServiceMock() as unknown as RevenueCatService,
        createConfigServiceMock({
          TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '2500',
          TOURNAMENT_PUBLICATION_TIER_HIGH_PRICE_CENTS: '8000',
        }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
      );
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 2500 },
      });
      prisma.category.count.mockResolvedValue(1);
      prisma.team.count.mockResolvedValue(3);
      prisma.tournamentPublicationOrder.create.mockResolvedValue({
        id: 'order-plan-2',
      });

      await paidService.payForTournamentTier('org-1', 'tournament-1', 'LARGE');

      expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({ amountCents: 5500 }), // 8000 - 2500
      );
    });

    it('returns PUBLISHED without charging when the chosen tier is already covered', async () => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 8000 },
      });
      prisma.category.count.mockResolvedValue(1);
      prisma.team.count.mockResolvedValue(3);

      const result = await service.payForTournamentTier(
        'org-1',
        'tournament-1',
        'STANDARD',
      );

      expect(result).toEqual({ status: 'PUBLISHED' });
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('records a free launch-promo order instead of charging when the promo covers the tournament', async () => {
      const paidService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        createRevenueCatServiceMock() as unknown as RevenueCatService,
        createConfigServiceMock({
          TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '2500',
          TOURNAMENT_PUBLICATION_TIER_HIGH_PRICE_CENTS: '8000',
        }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
      );
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 2500 },
      });
      prisma.category.count.mockResolvedValue(1);
      prisma.team.count.mockResolvedValue(3);
      organizationsService.launchPromoCoversTournament.mockResolvedValue(true);

      const result = await paidService.payForTournamentTier(
        'org-1',
        'tournament-1',
        'LARGE',
      );

      expect(result).toEqual({ status: 'PUBLISHED' });
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
      const [[createCall]] = prisma.tournamentPublicationOrder.create.mock
        .calls as [[{ data: Record<string, unknown> }]];
      expect(createCall.data).toEqual(
        expect.objectContaining({
          tournamentId: 'tournament-1',
          status: TournamentPublicationOrderStatus.PAID,
          amountCents: 0,
          tierCents: 5500, // the gap still counts as unlocked
          discountPercent: 100,
          launchPromo: true,
        }),
      );
    });
  });

  describe('listPublicationOrders', () => {
    it('rejects a tournament belonging to another organization', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ organizationId: 'org-2' }),
      );

      await expect(
        service.listPublicationOrders('org-1', 'tournament-1'),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.tournamentPublicationOrder.findMany).not.toHaveBeenCalled();
    });

    it('lists every order for the tournament, most recent first', async () => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      const paidAt = new Date('2026-08-01');
      prisma.tournamentPublicationOrder.findMany.mockResolvedValue([
        {
          id: 'order-1',
          status: TournamentPublicationOrderStatus.PAID,
          categoriesCount: 2,
          teamsCount: 10,
          amountCents: 2500,
          currency: 'eur',
          createdAt: paidAt,
          paidAt,
        },
      ]);

      const orders = await service.listPublicationOrders(
        'org-1',
        'tournament-1',
      );

      expect(prisma.tournamentPublicationOrder.findMany).toHaveBeenCalledWith({
        where: { tournamentId: 'tournament-1' },
        orderBy: { createdAt: 'desc' },
      });
      expect(orders).toEqual([
        {
          id: 'order-1',
          status: TournamentPublicationOrderStatus.PAID,
          categoriesCount: 2,
          teamsCount: 10,
          amountCents: 2500,
          currency: 'eur',
          createdAt: paidAt,
          paidAt,
        },
      ]);
    });
  });

  describe('publish / unpublish / archive / unarchive', () => {
    describe('assertReadyToPublish gate', () => {
      it('rejects publishing with no categories at all', async () => {
        prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
        prisma.category.findMany.mockResolvedValue([]);

        await expect(
          service.publish('org-1', 'tournament-1'),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.category.count).not.toHaveBeenCalled();
      });

      it('rejects publishing a category with no structure (no phases) chosen yet', async () => {
        prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
        prisma.category.findMany.mockResolvedValue([
          {
            id: 'category-1',
            divisions: [],
            tournament: { divisionsAsSeparateCompetitions: false },
          },
        ]);
        prisma.competitionPhase.findMany.mockResolvedValue([]);

        await expect(
          service.publish('org-1', 'tournament-1'),
        ).rejects.toBeInstanceOf(ConflictException);
      });

      it('rejects publishing a pools-based structure with no calendar generated yet', async () => {
        prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
        prisma.category.findMany.mockResolvedValue([
          {
            id: 'category-1',
            divisions: [],
            tournament: { divisionsAsSeparateCompetitions: false },
          },
        ]);
        prisma.competitionPhase.findMany.mockResolvedValue([
          { id: 'phase-1', type: 'GROUP_STAGE' },
        ]);
        prisma.match.count.mockResolvedValue(0);

        await expect(
          service.publish('org-1', 'tournament-1'),
        ).rejects.toBeInstanceOf(ConflictException);
      });

      it('allows publishing a pure KNOCKOUT_ONLY structure with no calendar to generate (no real GROUP_STAGE phase)', async () => {
        prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
        prisma.category.findMany.mockResolvedValue([
          {
            id: 'category-1',
            divisions: [],
            tournament: { divisionsAsSeparateCompetitions: false },
          },
        ]);
        // A knockout-only category has a real bracket and no real pool phase.
        prisma.competitionPhase.findMany.mockResolvedValueOnce([
          { id: 'bracket-1', type: 'KNOCKOUT' },
        ]);
        prisma.category.count.mockResolvedValue(1);
        prisma.team.count.mockResolvedValue(4);
        prisma.tournament.update.mockResolvedValue(
          tournamentFixture({ status: TournamentStatus.PUBLISHED }),
        );

        await expect(
          service.publish('org-1', 'tournament-1'),
        ).resolves.toMatchObject({ status: TournamentStatus.PUBLISHED });
        expect(prisma.match.count).not.toHaveBeenCalled();
      });

      it('allows publishing once structure and calendar are both ready', async () => {
        prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
        prisma.category.findMany.mockResolvedValue([
          {
            id: 'category-1',
            divisions: [],
            tournament: { divisionsAsSeparateCompetitions: false },
          },
        ]);
        prisma.competitionPhase.findMany.mockResolvedValue([
          { id: 'phase-1', type: 'GROUP_STAGE' },
        ]);
        prisma.match.count.mockResolvedValue(6);
        prisma.category.count.mockResolvedValue(1);
        prisma.team.count.mockResolvedValue(4);
        prisma.tournament.update.mockResolvedValue(
          tournamentFixture({ status: TournamentStatus.PUBLISHED }),
        );

        await expect(
          service.publish('org-1', 'tournament-1'),
        ).resolves.toMatchObject({ status: TournamentStatus.PUBLISHED });
      });

      describe('separated division scopes', () => {
        const category = {
          id: 'category-1',
          divisions: [{ id: 'division-a' }, { id: 'division-b' }],
          tournament: { divisionsAsSeparateCompetitions: true },
        };
        const phasesForEveryScope = (withoutStructure?: string | null) =>
          prisma.competitionPhase.findMany.mockImplementation(
            (args: { where: { divisionId: string | null } }) => {
              const divisionId = args.where.divisionId;
              if (divisionId === withoutStructure) return [];
              return [
                {
                  id: `phase-${divisionId ?? 'unassigned'}`,
                  type: 'GROUP_STAGE',
                },
              ];
            },
          );

        it('ignores the null-division scope once every team has a division', async () => {
          prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
          prisma.category.findMany.mockResolvedValue([category]);
          prisma.team.count.mockResolvedValue(0);
          phasesForEveryScope(null);

          await service.publish('org-1', 'tournament-1').catch(() => undefined);
          expect(prisma.competitionPhase.findMany).not.toHaveBeenCalledWith({
            where: {
              categoryId: 'category-1',
              divisionId: null,
              isSeedPhase: false,
            },
            select: { id: true, type: true },
          });
          expect(prisma.competitionPhase.findMany).toHaveBeenCalledWith({
            where: {
              categoryId: 'category-1',
              divisionId: 'division-b',
              isSeedPhase: false,
            },
            select: { id: true, type: true },
          });
        });

        it('requires a structure for the unassigned null-division scope', async () => {
          prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
          prisma.team.count.mockResolvedValue(1);
          prisma.category.findMany.mockResolvedValue([category]);
          phasesForEveryScope(null);

          await expect(
            service.publish('org-1', 'tournament-1'),
          ).rejects.toMatchObject({
            response: { code: 'PUBLISH_NO_STRUCTURE' },
          });
          expect(prisma.competitionPhase.findMany).toHaveBeenCalledWith({
            where: {
              categoryId: 'category-1',
              divisionId: null,
              isSeedPhase: false,
            },
            select: { id: true, type: true },
          });
        });

        it('requires a structure for every configured division scope', async () => {
          prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
          prisma.category.findMany.mockResolvedValue([category]);
          phasesForEveryScope('division-b');

          await expect(
            service.publish('org-1', 'tournament-1'),
          ).rejects.toMatchObject({
            response: { code: 'PUBLISH_NO_STRUCTURE' },
          });
          expect(prisma.competitionPhase.findMany).toHaveBeenLastCalledWith({
            where: {
              categoryId: 'category-1',
              divisionId: 'division-b',
              isSeedPhase: false,
            },
            select: { id: true, type: true },
          });
        });

        it('requires a pool calendar for the unassigned null-division scope', async () => {
          prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
          prisma.team.count.mockResolvedValue(1);
          prisma.category.findMany.mockResolvedValue([category]);
          phasesForEveryScope();
          prisma.match.count.mockImplementation(
            (args: { where: { group: { phaseId: { in: string[] } } } }) =>
              args.where.group.phaseId.in.includes('phase-unassigned') ? 0 : 1,
          );

          await expect(
            service.publish('org-1', 'tournament-1'),
          ).rejects.toMatchObject({
            response: { code: 'PUBLISH_NO_CALENDAR' },
          });
          expect(prisma.match.count).toHaveBeenCalledWith({
            where: { group: { phaseId: { in: ['phase-unassigned'] } } },
          });
        });

        it('requires a pool calendar for every configured division scope', async () => {
          prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
          prisma.category.findMany.mockResolvedValue([category]);
          phasesForEveryScope();
          prisma.match.count.mockImplementation(
            (args: { where: { group: { phaseId: { in: string[] } } } }) =>
              args.where.group.phaseId.in.includes('phase-division-b') ? 0 : 1,
          );

          await expect(
            service.publish('org-1', 'tournament-1'),
          ).rejects.toMatchObject({
            response: { code: 'PUBLISH_NO_CALENDAR' },
          });
          expect(prisma.match.count).toHaveBeenLastCalledWith({
            where: { group: { phaseId: { in: ['phase-division-b'] } } },
          });
        });

        it('allows publishing when every scope has structure and a pool calendar', async () => {
          prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
          prisma.category.findMany.mockResolvedValue([category]);
          phasesForEveryScope();
          prisma.category.count.mockResolvedValue(1);
          prisma.team.count.mockResolvedValue(4);
          prisma.tournament.update.mockResolvedValue(
            tournamentFixture({ status: TournamentStatus.PUBLISHED }),
          );

          await expect(
            service.publish('org-1', 'tournament-1'),
          ).resolves.toMatchObject({
            status: TournamentStatus.PUBLISHED,
          });
          expect(prisma.competitionPhase.findMany).toHaveBeenCalledTimes(3);
          expect(prisma.match.count).toHaveBeenCalledTimes(3);
        });
      });
    });

    // Calling publish() on an already-PUBLISHED tournament used to be
    // rejected outright (ConflictException) -- it's now the mechanism that
    // re-verifies and, if needed, charges for a tier upgrade after more
    // teams were added post-publication (feat/XXX, "toujours revérifier
    // lors d'une republication"). See the two tests below.
    it('re-confirms PUBLISHED without charging when republishing a tournament still within its paid tier', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 0 },
      });
      prisma.category.count.mockResolvedValue(1);
      prisma.team.count.mockResolvedValue(3); // still free tier, same as when first published
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );

      const result = await service.publish('org-1', 'tournament-1');

      expect(result).toMatchObject({ status: TournamentStatus.PUBLISHED });
      expect(prisma.tournamentPublicationOrder.create).not.toHaveBeenCalled();
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('requires an upgrade payment (only the gap, not the full new tier) when republishing a tournament that grew past its paid tier', async () => {
      const paidService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        createRevenueCatServiceMock() as unknown as RevenueCatService,
        createConfigServiceMock({
          TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '2500',
          TOURNAMENT_PUBLICATION_TIER_HIGH_PRICE_CENTS: '8000',
        }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
      );
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      // Already paid the mid tier (2500) once, at first publication.
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 2500 },
      });
      prisma.category.count.mockResolvedValue(1);
      prisma.team.count.mockResolvedValue(49); // now past the mid tier's 48-team bound
      prisma.tournamentPublicationOrder.create.mockResolvedValue({
        id: 'order-2',
      });

      const result = await paidService.publish('org-1', 'tournament-1');

      const [[createCall]] = prisma.tournamentPublicationOrder.create.mock
        .calls as [[{ data: { amountCents: number; tierCents: number } }]];
      expect(createCall.data.amountCents).toBe(5500); // 8000 - 2500, not the full 8000
      expect(createCall.data.tierCents).toBe(5500);
      expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({ amountCents: 5500 }),
      );
      expect(result).toEqual({
        status: 'PENDING_PAYMENT',
        checkoutUrl: 'https://checkout.stripe.example/cs_test_publish_123',
        iapProductId: 'tournament_publication_upgrade_standard_to_large',
      });
      expect(prisma.tournament.update).not.toHaveBeenCalled();
    });

    // Regression for a real bug caught via manual end-to-end testing (not
    // catchable by the mock-based tests above, since they hand back
    // whatever aggregate shape they're told to regardless of correctness):
    // every PAID order's amountCents is itself already a gap/top-up amount
    // (see publish()'s own comment), so "what's been paid so far" must be
    // the SUM of every PAID order, never just the largest one -- summing
    // the wrong way (_max) under-counted as soon as a tournament crossed a
    // SECOND tier (FREE->STANDARD->LARGE): the LARGE top-up's own amount
    // (5500) is smaller than the STANDARD order before it (2500 isn't, but
    // e.g. a tournament re-priced by a config change could easily produce
    // this), so _max([2500, 5500]) landing on 5500 would make the system
    // think only 5500 -- not the true 8000 -- had ever been paid, and
    // demand a second, overlapping payment for the tier it already fully
    // covers. Asserting the aggregate call shape directly (not just the
    // number it's mocked to return) is what actually guards against
    // regressing back to _max.
    it('sums every PAID order (not just the largest) when checking how much has already been paid', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 8000 }, // 2500 (STANDARD) + 5500 (LARGE top-up)
      });
      prisma.category.count.mockResolvedValue(1);
      prisma.team.count.mockResolvedValue(49);
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );

      const result = await service.publish('org-1', 'tournament-1');

      expect(prisma.tournamentPublicationOrder.aggregate).toHaveBeenCalledWith(
        expect.objectContaining({ _sum: { tierCents: true } }),
      );
      expect(result).toMatchObject({ status: TournamentStatus.PUBLISHED });
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('rejects publishing for a suspended organization, before even loading the tournament', async () => {
      organizationsService.assertNotSuspended.mockRejectedValue(
        new ForbiddenException(
          'Cette organisation est suspendue, contactez le support.',
        ),
      );

      await expect(
        service.publish('org-1', 'tournament-1'),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.tournament.findUnique).not.toHaveBeenCalled();
    });

    it('publishes for free and records a PAID order when the computed fee is 0', async () => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournamentPublicationOrder.findFirst.mockResolvedValue(null);
      prisma.category.count.mockResolvedValue(0);
      prisma.team.count.mockResolvedValue(0);
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );

      const result = await service.publish('org-1', 'tournament-1');

      expect(result).toMatchObject({ status: TournamentStatus.PUBLISHED });
      const [[createCall]] = prisma.tournamentPublicationOrder.create.mock
        .calls as [
        [{ data: { status: string; amountCents: number; tierCents: number } }],
      ];
      expect(createCall.data.status).toBe(
        TournamentPublicationOrderStatus.PAID,
      );
      expect(createCall.data.amountCents).toBe(0);
      expect(createCall.data.tierCents).toBe(0);
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('creates a Stripe checkout session and does not publish yet when the team count lands in a paid tier', async () => {
      const paidService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        createRevenueCatServiceMock() as unknown as RevenueCatService,
        createConfigServiceMock({
          TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '2500',
        }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
      );
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournamentPublicationOrder.findFirst.mockResolvedValue(null);
      prisma.category.count.mockResolvedValue(2);
      prisma.team.count.mockResolvedValue(10); // between the 8/48 tier bounds
      prisma.tournamentPublicationOrder.create.mockResolvedValue({
        id: 'order-1',
      });

      const result = await paidService.publish('org-1', 'tournament-1');

      expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({ amountCents: 2500, currency: 'eur' }),
      );
      expect(result).toEqual({
        status: 'PENDING_PAYMENT',
        checkoutUrl: 'https://checkout.stripe.example/cs_test_publish_123',
        iapProductId: 'tournament_publication_standard',
      });
      expect(prisma.tournament.update).not.toHaveBeenCalled();
    });

    it('publishes one of the first 3 tournaments for free in Grand format (welcome offer)', async () => {
      const paidService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        createRevenueCatServiceMock() as unknown as RevenueCatService,
        createConfigServiceMock({
          TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '2500',
          TOURNAMENT_PUBLICATION_TIER_HIGH_PRICE_CENTS: '8000',
        }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
      );
      organizationsService.consumeWelcomeOffer.mockResolvedValue(true);
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.category.count.mockResolvedValue(2);
      prisma.team.count.mockResolvedValue(10); // a paid tier otherwise
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );

      await paidService.publish('org-1', 'tournament-1');

      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
      expect(prisma.tournamentPublicationOrder.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          status: 'PAID',
          amountCents: 0,
          tierCents: 8000,
          welcomeOffer: true,
        }) as unknown,
      });
      expect(prisma.tournament.update).toHaveBeenCalled();
    });

    it('does not take a welcome slot for a tournament already published once', async () => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.category.count.mockResolvedValue(1);
      prisma.team.count.mockResolvedValue(4);
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 0 },
      });

      await service.publish('org-1', 'tournament-1');

      expect(organizationsService.consumeWelcomeOffer).not.toHaveBeenCalled();
    });

    it.each([
      [8, 0], // free tier upper bound
      [9, 2500], // just above it -> mid tier
      [48, 2500], // mid tier upper bound
      [49, 8000], // just above it -> high tier
    ])(
      'computes the tiered fee for %i teams as %i cents',
      async (teamsCount, expectedAmountCents) => {
        const paidService = new TournamentsService(
          prisma as unknown as PrismaService,
          stripeService as unknown as StripeService,
          createRevenueCatServiceMock() as unknown as RevenueCatService,
          createConfigServiceMock({
            TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '2500',
            TOURNAMENT_PUBLICATION_TIER_HIGH_PRICE_CENTS: '8000',
          }),
          organizationsService as unknown as OrganizationsService,
          mailService as unknown as MailService,
        );
        prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
        prisma.tournamentPublicationOrder.findFirst.mockResolvedValue(null);
        prisma.category.count.mockResolvedValue(1);
        prisma.team.count.mockResolvedValue(teamsCount);
        prisma.tournamentPublicationOrder.create.mockResolvedValue({
          id: 'order-1',
        });
        prisma.tournament.update.mockResolvedValue(
          tournamentFixture({ status: TournamentStatus.PUBLISHED }),
        );

        await paidService.publish('org-1', 'tournament-1');

        if (expectedAmountCents === 0) {
          expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
        } else {
          expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
            expect.objectContaining({ amountCents: expectedAmountCents }),
          );
        }
      },
    );

    it('publishes for free without charging when the organization has an active subscription', async () => {
      organizationsService.hasActiveSubscription.mockResolvedValue(true);
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournamentPublicationOrder.findFirst.mockResolvedValue(null);
      prisma.category.count.mockResolvedValue(3);
      prisma.team.count.mockResolvedValue(50); // would be the high tier otherwise
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );

      const result = await service.publish('org-1', 'tournament-1');

      expect(result).toMatchObject({ status: TournamentStatus.PUBLISHED });
      const [[createCall]] = prisma.tournamentPublicationOrder.create.mock
        .calls as [
        [{ data: { status: string; amountCents: number; tierCents: number } }],
      ];
      expect(createCall.data.amountCents).toBe(0);
      expect(createCall.data.tierCents).toBe(0);
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('skips payment and publishes directly when a PAID order already covers the current tier (republish)', async () => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournamentPublicationOrder.aggregate.mockResolvedValue({
        _sum: { tierCents: 0 },
      });
      prisma.category.count.mockResolvedValue(1);
      prisma.team.count.mockResolvedValue(3);
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );

      const result = await service.publish('org-1', 'tournament-1');

      expect(result).toMatchObject({ status: TournamentStatus.PUBLISHED });
      expect(prisma.tournamentPublicationOrder.create).not.toHaveBeenCalled();
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
    });

    it('rejects unpublishing a tournament that is not published', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.DRAFT }),
      );

      await expect(
        service.unpublish('org-1', 'tournament-1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('archives a tournament and stamps archivedAt', async () => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({
          status: TournamentStatus.ARCHIVED,
          archivedAt: new Date(),
        }),
      );

      const result = await service.archive('org-1', 'tournament-1');

      expect(result.status).toBe(TournamentStatus.ARCHIVED);
      const [[updateCall]] = prisma.tournament.update.mock.calls as [
        [{ data: { status: TournamentStatus; archivedAt: Date } }],
      ];
      expect(updateCall.data.status).toBe(TournamentStatus.ARCHIVED);
      expect(updateCall.data.archivedAt).toBeInstanceOf(Date);
    });

    it('rejects archiving an already-archived tournament', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.ARCHIVED }),
      );

      await expect(
        service.archive('org-1', 'tournament-1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('unarchive always returns to DRAFT regardless of the prior status', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.ARCHIVED }),
      );
      prisma.tournament.update.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.DRAFT, archivedAt: null }),
      );

      const result = await service.unarchive('org-1', 'tournament-1');

      expect(result.status).toBe(TournamentStatus.DRAFT);
      expect(prisma.tournament.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: TournamentStatus.DRAFT, archivedAt: null },
        }),
      );
    });

    it('rejects unarchiving a tournament that is not archived', async () => {
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.DRAFT }),
      );

      await expect(
        service.unarchive('org-1', 'tournament-1'),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('handlePublicationStripeEvent', () => {
    function checkoutCompletedEvent(sessionId: string): Stripe.Event {
      return {
        type: 'checkout.session.completed',
        data: { object: { id: sessionId, payment_intent: 'pi_123' } },
      } as unknown as Stripe.Event;
    }

    it('emails every org admin a receipt once the order is confirmed PAID', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: TournamentPublicationOrderStatus.PENDING_PAYMENT,
        tournamentId: 'tournament-1',
        amountCents: 2500,
        currency: 'eur',
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
      });
      prisma.tournamentPublicationOrder.update.mockResolvedValue({
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
        amountCents: 2500,
        currency: 'eur',
      });
      prisma.tournament.update.mockResolvedValue({});
      organizationsService.getAdminEmails.mockResolvedValue([
        'admin1@example.com',
        'admin2@example.com',
      ]);

      await service.handlePublicationStripeEvent(
        checkoutCompletedEvent('cs_test_publish_123'),
      );

      expect(organizationsService.getAdminEmails).toHaveBeenCalledWith('org-1');
      expect(mailService.sendPublicationReceiptEmail).toHaveBeenCalledTimes(2);
      expect(mailService.sendPublicationReceiptEmail).toHaveBeenCalledWith(
        'admin1@example.com',
        'Coupe de printemps',
        2500,
        'eur',
        null,
        'fr',
      );
    });

    it('still confirms the payment even if the receipt email fails', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: TournamentPublicationOrderStatus.PENDING_PAYMENT,
        tournamentId: 'tournament-1',
        amountCents: 2500,
        currency: 'eur',
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
      });
      prisma.tournamentPublicationOrder.update.mockResolvedValue({
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
        amountCents: 2500,
        currency: 'eur',
      });
      prisma.tournament.update.mockResolvedValue({});
      organizationsService.getAdminEmails.mockResolvedValue([
        'admin1@example.com',
      ]);
      mailService.sendPublicationReceiptEmail.mockRejectedValue(
        new Error('SMTP unreachable'),
      );

      await expect(
        service.handlePublicationStripeEvent(
          checkoutCompletedEvent('cs_test_publish_123'),
        ),
      ).resolves.toBeUndefined();
      expect(prisma.tournamentPublicationOrder.update).toHaveBeenCalled();
    });

    it('does not email anyone for an unknown session or an already-PAID order', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue(null);

      await service.handlePublicationStripeEvent(
        checkoutCompletedEvent('cs_not_ours'),
      );

      expect(mailService.sendPublicationReceiptEmail).not.toHaveBeenCalled();
    });
  });

  describe('confirmPublicationPayment', () => {
    it('is a silent no-op when no order matches the session id, and just returns the tournament', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue(null);
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());

      const result = await service.confirmPublicationPayment(
        'org-1',
        'tournament-1',
        'cs_not_ours',
      );

      expect(stripeService.retrieveCheckoutSession).not.toHaveBeenCalled();
      expect(result.id).toBe('tournament-1');
    });

    it('is a silent no-op when the order belongs to a different tournament', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: TournamentPublicationOrderStatus.PENDING_PAYMENT,
        tournamentId: 'other-tournament',
        amountCents: 2500,
        currency: 'eur',
        tournament: { name: 'Autre', organizationId: 'org-1' },
      });
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());

      await service.confirmPublicationPayment(
        'org-1',
        'tournament-1',
        'cs_test_publish_123',
      );

      expect(stripeService.retrieveCheckoutSession).not.toHaveBeenCalled();
    });

    it('is a silent no-op when the order is already PAID', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: TournamentPublicationOrderStatus.PAID,
        tournamentId: 'tournament-1',
        amountCents: 2500,
        currency: 'eur',
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
      });
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());

      await service.confirmPublicationPayment(
        'org-1',
        'tournament-1',
        'cs_test_publish_123',
      );

      expect(stripeService.retrieveCheckoutSession).not.toHaveBeenCalled();
    });

    it('does not apply the session when Stripe reports it is not yet paid', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: TournamentPublicationOrderStatus.PENDING_PAYMENT,
        tournamentId: 'tournament-1',
        amountCents: 2500,
        currency: 'eur',
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
      });
      stripeService.retrieveCheckoutSession.mockResolvedValue({
        id: 'cs_test_publish_123',
        payment_status: 'unpaid',
      });
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());

      await service.confirmPublicationPayment(
        'org-1',
        'tournament-1',
        'cs_test_publish_123',
      );

      expect(prisma.tournamentPublicationOrder.update).not.toHaveBeenCalled();
    });

    it('retrieves the session from Stripe and applies it when paid, emailing the receipt', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: TournamentPublicationOrderStatus.PENDING_PAYMENT,
        tournamentId: 'tournament-1',
        amountCents: 2500,
        currency: 'eur',
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
      });
      stripeService.retrieveCheckoutSession.mockResolvedValue({
        id: 'cs_test_publish_123',
        payment_status: 'paid',
        payment_intent: 'pi_123',
      });
      prisma.tournamentPublicationOrder.update.mockResolvedValue({
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
        amountCents: 2500,
        currency: 'eur',
      });
      prisma.tournament.update.mockResolvedValue({});
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      organizationsService.getAdminEmails.mockResolvedValue([
        'admin1@example.com',
      ]);

      const result = await service.confirmPublicationPayment(
        'org-1',
        'tournament-1',
        'cs_test_publish_123',
      );

      expect(stripeService.retrieveCheckoutSession).toHaveBeenCalledWith(
        'cs_test_publish_123',
      );
      expect(prisma.tournamentPublicationOrder.update).toHaveBeenCalled();
      expect(mailService.sendPublicationReceiptEmail).toHaveBeenCalledWith(
        'admin1@example.com',
        'Coupe de printemps',
        2500,
        'eur',
        null,
        'fr',
      );
      expect(result.status).toBe(TournamentStatus.PUBLISHED);
    });

    it('records the actual (post-discount) amount Stripe charged, not the pre-discount ask', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: TournamentPublicationOrderStatus.PENDING_PAYMENT,
        tournamentId: 'tournament-1',
        // Pre-discount price the row was created with at checkout-session
        // creation time (createPendingPublicationCheckout) -- a coupon
        // redeemed on Stripe's checkout page means the actual charge,
        // below, is lower.
        amountCents: 4900,
        currency: 'eur',
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
      });
      stripeService.retrieveCheckoutSession.mockResolvedValue({
        id: 'cs_test_publish_123',
        payment_status: 'paid',
        payment_intent: 'pi_123',
        // A promo code applied at checkout.
        amount_total: 3430,
      });
      prisma.tournamentPublicationOrder.update.mockResolvedValue({
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
        amountCents: 3430,
        currency: 'eur',
      });
      prisma.tournament.update.mockResolvedValue({});
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      organizationsService.getAdminEmails.mockResolvedValue([
        'admin1@example.com',
      ]);

      await service.confirmPublicationPayment(
        'org-1',
        'tournament-1',
        'cs_test_publish_123',
      );

      const [[updateCall]] = prisma.tournamentPublicationOrder.update.mock
        .calls as [[{ data: { amountCents: number } }]];
      expect(updateCall.data.amountCents).toBe(3430);
      expect(mailService.sendPublicationReceiptEmail).toHaveBeenCalledWith(
        'admin1@example.com',
        'Coupe de printemps',
        3430,
        'eur',
        null,
        'fr',
      );
    });

    it('captures a percentage-off coupon applied at checkout', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: TournamentPublicationOrderStatus.PENDING_PAYMENT,
        tournamentId: 'tournament-1',
        amountCents: 1900,
        currency: 'eur',
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
      });
      stripeService.retrieveCheckoutSession
        .mockResolvedValueOnce({
          id: 'cs_test_publish_123',
          payment_status: 'paid',
          payment_intent: 'pi_123',
          amount_total: 950,
        })
        .mockResolvedValueOnce({
          id: 'cs_test_publish_123',
          total_details: {
            breakdown: {
              discounts: [
                {
                  discount: {
                    source: { coupon: { percent_off: 50, amount_off: null } },
                  },
                },
              ],
            },
          },
        });
      prisma.tournamentPublicationOrder.update.mockResolvedValue({
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
        amountCents: 950,
        currency: 'eur',
      });
      prisma.tournament.update.mockResolvedValue({});
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      organizationsService.getAdminEmails.mockResolvedValue([
        'admin1@example.com',
      ]);

      await service.confirmPublicationPayment(
        'org-1',
        'tournament-1',
        'cs_test_publish_123',
      );

      expect(stripeService.retrieveCheckoutSession).toHaveBeenNthCalledWith(
        2,
        'cs_test_publish_123',
        ['total_details.breakdown.discounts.discount.source.coupon'],
      );
      const [[updateCall]] = prisma.tournamentPublicationOrder.update.mock
        .calls as [
        [
          {
            data: {
              discountPercent: number | null;
              discountAmountCents: number | null;
            };
          },
        ],
      ];
      expect(updateCall.data.discountPercent).toBe(50);
      expect(updateCall.data.discountAmountCents).toBeNull();
    });

    it('captures a fixed-amount-off coupon applied at checkout', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: TournamentPublicationOrderStatus.PENDING_PAYMENT,
        tournamentId: 'tournament-1',
        amountCents: 1900,
        currency: 'eur',
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
      });
      stripeService.retrieveCheckoutSession
        .mockResolvedValueOnce({
          id: 'cs_test_publish_123',
          payment_status: 'paid',
          payment_intent: 'pi_123',
          amount_total: 1400,
        })
        .mockResolvedValueOnce({
          id: 'cs_test_publish_123',
          total_details: {
            breakdown: {
              discounts: [
                {
                  discount: {
                    source: { coupon: { percent_off: null, amount_off: 500 } },
                  },
                },
              ],
            },
          },
        });
      prisma.tournamentPublicationOrder.update.mockResolvedValue({
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
        amountCents: 1400,
        currency: 'eur',
      });
      prisma.tournament.update.mockResolvedValue({});
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      organizationsService.getAdminEmails.mockResolvedValue([
        'admin1@example.com',
      ]);

      await service.confirmPublicationPayment(
        'org-1',
        'tournament-1',
        'cs_test_publish_123',
      );

      const [[updateCall]] = prisma.tournamentPublicationOrder.update.mock
        .calls as [
        [
          {
            data: {
              discountPercent: number | null;
              discountAmountCents: number | null;
            };
          },
        ],
      ];
      expect(updateCall.data.discountPercent).toBeNull();
      expect(updateCall.data.discountAmountCents).toBe(500);
    });

    it('leaves both discount fields null when no coupon was applied', async () => {
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue({
        id: 'order-1',
        status: TournamentPublicationOrderStatus.PENDING_PAYMENT,
        tournamentId: 'tournament-1',
        amountCents: 1900,
        currency: 'eur',
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
      });
      stripeService.retrieveCheckoutSession
        .mockResolvedValueOnce({
          id: 'cs_test_publish_123',
          payment_status: 'paid',
          payment_intent: 'pi_123',
          amount_total: 1900,
        })
        .mockResolvedValueOnce({
          id: 'cs_test_publish_123',
          total_details: { breakdown: { discounts: [] } },
        });
      prisma.tournamentPublicationOrder.update.mockResolvedValue({
        tournament: { name: 'Coupe de printemps', organizationId: 'org-1' },
        amountCents: 1900,
        currency: 'eur',
      });
      prisma.tournament.update.mockResolvedValue({});
      prisma.tournament.findUnique.mockResolvedValue(
        tournamentFixture({ status: TournamentStatus.PUBLISHED }),
      );
      organizationsService.getAdminEmails.mockResolvedValue([
        'admin1@example.com',
      ]);

      await service.confirmPublicationPayment(
        'org-1',
        'tournament-1',
        'cs_test_publish_123',
      );

      const [[updateCall]] = prisma.tournamentPublicationOrder.update.mock
        .calls as [
        [
          {
            data: {
              discountPercent: number | null;
              discountAmountCents: number | null;
            };
          },
        ],
      ];
      expect(updateCall.data.discountPercent).toBeNull();
      expect(updateCall.data.discountAmountCents).toBeNull();
    });
  });

  // Regression coverage for the 2026-09-29 App Review rejection under
  // Guideline 2.1(b) ("Could not confirm your subscription") -- the same
  // RevenueCat read-after-write race this method shares with
  // OrganizationsService.confirmSubscriptionPaymentViaIap (see
  // RevenueCatService.fetchSubscriberUntil's own doc comment). These tests
  // only check this method wires fetchSubscriberUntil correctly (isReady
  // predicate, existingTransactionIds exclusion, product id); the retry
  // loop itself is covered in revenuecat.service.spec.ts.
  describe('confirmPublicationPaymentViaIap', () => {
    const DTO = {
      productId: IAP_PRODUCT_IDS.TOURNAMENT_PUBLICATION_STANDARD,
    };

    function createPaidService() {
      return new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        revenueCatService as unknown as RevenueCatService,
        createConfigServiceMock({
          TOURNAMENT_PUBLICATION_TIER_MID_PRICE_CENTS: '2500',
        }),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
      );
    }

    it('rejects when RevenueCat never reports a matching purchase (fetchSubscriberUntil exhausted its own attempts)', async () => {
      const paidService = createPaidService();
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournamentPublicationOrder.findMany.mockResolvedValue([]);
      revenueCatService.fetchSubscriberUntil.mockResolvedValue({
        original_app_user_id: 'user-1',
        non_subscriptions: {},
        subscriptions: {},
      });

      await expect(
        paidService.confirmPublicationPaymentViaIap(
          'org-1',
          'tournament-1',
          'user-1',
          DTO,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.tournamentPublicationOrder.create).not.toHaveBeenCalled();
    });

    it('excludes purchases already recorded against another order, even once RevenueCat reports them', async () => {
      const paidService = createPaidService();
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournamentPublicationOrder.findMany.mockResolvedValue([
        { revenueCatTransactionId: 'txn-already-used' },
      ]);
      revenueCatService.fetchSubscriberUntil.mockResolvedValue({
        original_app_user_id: 'user-1',
        non_subscriptions: {
          [DTO.productId]: [
            {
              id: 'txn-already-used',
              purchase_date: '2026-01-01T00:00:00Z',
              store: 'app_store',
              is_sandbox: true,
            },
          ],
        },
        subscriptions: {},
      });

      await expect(
        paidService.confirmPublicationPaymentViaIap(
          'org-1',
          'tournament-1',
          'user-1',
          DTO,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);

      // Confirms the isReady predicate passed to fetchSubscriberUntil
      // actually applies the same exclusion rather than treating any
      // purchase (even an already-recorded one) as ready.
      const [, isReady] = revenueCatService.fetchSubscriberUntil.mock
        .calls[0] as [string, (s: unknown) => boolean];
      expect(
        isReady({
          non_subscriptions: {
            [DTO.productId]: [{ id: 'txn-already-used' }],
          },
          subscriptions: {},
        }),
      ).toBe(false);
      expect(
        isReady({
          non_subscriptions: { [DTO.productId]: [{ id: 'txn-new' }] },
          subscriptions: {},
        }),
      ).toBe(true);
    });

    it('records a PAID order and publishes once RevenueCat reports a new, unrecorded purchase', async () => {
      const paidService = createPaidService();
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournamentPublicationOrder.findMany.mockResolvedValue([]);
      prisma.tournamentPublicationOrder.findUnique.mockResolvedValue(null); // applyPaidPublicationViaIap's own dedupe check
      revenueCatService.fetchSubscriberUntil.mockResolvedValue({
        original_app_user_id: 'user-1',
        non_subscriptions: {
          [DTO.productId]: [
            {
              id: 'txn-new',
              purchase_date: '2026-01-01T00:00:00Z',
              store: 'app_store',
              is_sandbox: true,
            },
          ],
        },
        subscriptions: {},
      });
      prisma.category.count.mockResolvedValue(1);
      prisma.team.count.mockResolvedValue(9);
      prisma.tournamentPublicationOrder.create.mockResolvedValue({
        id: 'order-1',
      });
      prisma.tournament.update.mockResolvedValue({});

      const result = await paidService.confirmPublicationPaymentViaIap(
        'org-1',
        'tournament-1',
        'user-1',
        DTO,
      );

      expect(revenueCatService.fetchSubscriberUntil).toHaveBeenCalledWith(
        'user-1',
        expect.any(Function),
      );
      const [[createCall]] = prisma.tournamentPublicationOrder.create.mock
        .calls as [
        [
          {
            data: {
              revenueCatTransactionId: string;
              amountCents: number;
              tierCents: number;
            };
          },
        ],
      ];
      expect(createCall.data.revenueCatTransactionId).toBe('txn-new');
      expect(createCall.data.amountCents).toBe(2500);
      expect(createCall.data.tierCents).toBe(2500);
      expect(result.id).toBe('tournament-1');
    });
  });

  describe('duplicate', () => {
    it('copies categories, divisions and administrators, and the clone is always DRAFT', async () => {
      const source = tournamentFixture({
        status: TournamentStatus.ARCHIVED,
        name: 'Édition 2025',
      });
      const clone = tournamentFixture({
        id: 'tournament-clone',
        name: 'Édition 2025 (copie)',
        status: TournamentStatus.DRAFT,
      });
      prisma.tournament.findUnique
        .mockResolvedValueOnce(source)
        .mockResolvedValueOnce(clone);
      prisma.tournament.create.mockResolvedValue(clone);
      prisma.category.findMany.mockResolvedValue([
        {
          id: 'category-1',
          name: 'U10',
          position: 0,
          divisions: [
            { id: 'division-1', name: 'A', colorHex: '#FF0000', position: 0 },
          ],
        },
      ]);
      prisma.category.create.mockResolvedValue({ id: 'new-category-1' });
      prisma.tournamentAdministrator.findMany.mockResolvedValue([
        {
          id: 'admin-1',
          userId: 'user-1',
          permissions: [{ permissionId: 'perm-1' }],
        },
      ]);
      prisma.tournamentAdministrator.create.mockResolvedValue({
        id: 'new-admin-1',
      });

      const result = await service.duplicate('org-1', 'tournament-1', {});

      expect(result.name).toBe('Édition 2025 (copie)');
      const [[createCall]] = prisma.tournament.create.mock.calls as [
        [{ data: { status: TournamentStatus } }],
      ];
      expect(createCall.data.status).toBe(TournamentStatus.DRAFT);
      const [[divisionCreateCall]] = prisma.division.create.mock.calls as [
        [{ data: { categoryId: string; name: string } }],
      ];
      expect(divisionCreateCall.data.categoryId).toBe('new-category-1');
      expect(divisionCreateCall.data.name).toBe('A');
      expect(
        prisma.tournamentAdministratorPermission.create,
      ).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            tournamentAdministratorId: 'new-admin-1',
            permissionId: 'perm-1',
          },
        }),
      );
    });

    it('uses a custom name when provided instead of the default suffix', async () => {
      prisma.tournament.findUnique.mockResolvedValue(tournamentFixture());
      prisma.tournament.create.mockResolvedValue(
        tournamentFixture({ id: 'tournament-clone' }),
      );
      prisma.category.findMany.mockResolvedValue([]);
      prisma.tournamentAdministrator.findMany.mockResolvedValue([]);

      await service.duplicate('org-1', 'tournament-1', {
        name: 'Édition 2026',
      });

      const [[createCall]] = prisma.tournament.create.mock.calls as [
        [{ data: { name: string } }],
      ];
      expect(createCall.data.name).toBe('Édition 2026');
    });
  });

  describe('list', () => {
    it('adds the first venue name for the admin list, null without venue', async () => {
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({
          id: 't-1',
          venues: [{ name: 'Stade Marius Réquier' }],
          categories: [{ name: 'U11' }],
          format: '8 vs 8',
        }),
        tournamentFixture({ id: 't-2', venues: [] }),
      ]);

      const result = await service.list('org-1');

      expect(result).toEqual([
        expect.objectContaining({
          id: 't-1',
          venueName: 'Stade Marius Réquier',
          // Shown on the cards.
          categoryNames: ['U11'],
          format: '8 vs 8',
        }),
        expect.objectContaining({ id: 't-2', venueName: null }),
      ]);
    });

    it('flags which tournaments have QR code / export PDF unlocked', async () => {
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({ id: 'big', venues: [], _count: { teams: 20 } }),
        tournamentFixture({
          id: 'paid',
          venues: [],
          _count: { teams: 4 },
          publicationOrders: [{ tierCents: 2500, welcomeOffer: false }],
        }),
        tournamentFixture({
          id: 'small',
          venues: [],
          _count: { teams: 4 },
          publicationOrders: [{ tierCents: 0, welcomeOffer: false }],
        }),
        tournamentFixture({
          id: 'welcome',
          venues: [],
          _count: { teams: 4 },
          publicationOrders: [{ tierCents: 0, welcomeOffer: true }],
        }),
        tournamentFixture({
          id: 'draft',
          venues: [],
          _count: { teams: 4 },
          publicationOrders: [],
        }),
      ]);

      const result = await service.list('org-1');

      // No welcome slot left (mock): the never-published draft stays locked.
      expect(result.map((t) => [t.id, t.premiumUnlocked])).toEqual([
        ['big', true],
        ['paid', true],
        ['small', false],
        ['welcome', true],
        ['draft', false],
      ]);
    });

    it('unlocks a never-published draft while a welcome slot remains', async () => {
      organizationsService.welcomeOffersRemaining.mockResolvedValue(2);
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({
          id: 'draft',
          venues: [],
          _count: { teams: 4 },
          publicationOrders: [],
        }),
        tournamentFixture({
          id: 'small',
          venues: [],
          _count: { teams: 4 },
          publicationOrders: [{ tierCents: 0, welcomeOffer: false }],
        }),
      ]);

      const result = await service.list('org-1');

      expect(result.map((t) => [t.id, t.premiumUnlocked])).toEqual([
        ['draft', true],
        ['small', false],
      ]);
    });
  });

  describe('listPublished', () => {
    it('gives each card its organizing club, or no organizer at all', async () => {
      const clubDirectory = {
        namesForExternalIds: jest
          .fn()
          .mockResolvedValue(new Map([['fff:553079', 'ET.S Milloise']])),
      };
      const clubService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        revenueCatService as unknown as RevenueCatService,
        createConfigServiceMock(),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
        undefined,
        clubDirectory as unknown as ClubDirectoryService,
      );
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({
          id: 't-club',
          status: TournamentStatus.PUBLISHED,
          organizerClubId: 'fff:553079',
          venues: [],
        }),
        tournamentFixture({
          id: 't-no-club',
          status: TournamentStatus.PUBLISHED,
          venues: [],
        }),
      ]);

      const result = await clubService.listPublished();

      expect(result.map((item) => item.organizerName)).toEqual([
        'ET.S Milloise',
        null,
      ]);
    });

    it('filters on PUBLISHED status and returns a card-ready shape', async () => {
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({
          status: TournamentStatus.PUBLISHED,
          slug: 'coupe-de-printemps',
          venues: [{ name: 'Gymnase municipal', address: '1 rue du Stade' }],
        }),
      ]);

      const result = await service.listPublished();

      expect(prisma.tournament.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { status: TournamentStatus.PUBLISHED, isListed: true },
        }),
      );
      expect(result).toEqual([
        expect.objectContaining({
          slug: 'coupe-de-printemps',
          sportName: SPORT.name,
          location: '1 rue du Stade',
        }),
      ]);
    });

    it('falls back to the venue name when it has no address', async () => {
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({
          status: TournamentStatus.PUBLISHED,
          venues: [{ name: 'Gymnase municipal', address: null }],
        }),
      ]);

      const [result] = await service.listPublished();

      expect(result.location).toBe('Gymnase municipal');
    });

    it('omits the location entirely for an online tournament, even with a venue', async () => {
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({
          status: TournamentStatus.PUBLISHED,
          isOnline: true,
          venues: [{ name: 'Gymnase municipal', address: '1 rue du Stade' }],
        }),
      ]);

      const [result] = await service.listPublished();

      expect(result.location).toBeNull();
    });

    it('returns null location when there is no venue at all', async () => {
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({ status: TournamentStatus.PUBLISHED, venues: [] }),
      ]);

      const [result] = await service.listPublished();

      expect(result.location).toBeNull();
    });

    it('fills lastMatchDate with the latest scheduled match end time', async () => {
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({
          id: 'tournament-1',
          status: TournamentStatus.PUBLISHED,
          venues: [],
        }),
      ]);
      const earlier = new Date('2026-10-13T09:00:00.000Z');
      const latest = new Date('2026-10-13T10:20:00.000Z');
      prisma.timeSlot.findMany.mockResolvedValue([
        {
          endTime: earlier,
          field: { venue: { tournamentId: 'tournament-1' } },
        },
        { endTime: latest, field: { venue: { tournamentId: 'tournament-1' } } },
      ]);

      const [result] = await service.listPublished();

      expect(result.lastMatchDate).toEqual(latest);
    });

    it('leaves lastMatchDate null when no matches are scheduled', async () => {
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({ status: TournamentStatus.PUBLISHED, venues: [] }),
      ]);

      const [result] = await service.listPublished();

      expect(result.lastMatchDate).toBeNull();
    });
  });

  describe('searchPublished', () => {
    it('combines every provided filter with AND, plus the same PUBLISHED/isListed gate as listPublished', async () => {
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({
          status: TournamentStatus.PUBLISHED,
          slug: 'coupe-de-printemps',
          venues: [{ name: 'Gymnase municipal', address: '1 rue du Stade' }],
          organization: { name: 'Ada Tournaments' },
        }),
      ]);
      prisma.tournament.count.mockResolvedValue(1);

      const result = await service.searchPublished({
        q: 'Printemps',
        sportId: SPORT.id,
        location: 'Gymnase',
        dateFrom: '2027-01-01',
        page: 1,
        pageSize: 20,
      });

      expect(prisma.tournament.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            status: TournamentStatus.PUBLISHED,
            isListed: true,
            sportId: SPORT.id,
            name: { contains: 'Printemps', mode: 'insensitive' },
            startDate: { gte: new Date('2027-01-01') },
            venues: {
              some: {
                OR: [
                  { name: { contains: 'Gymnase', mode: 'insensitive' } },
                  { address: { contains: 'Gymnase', mode: 'insensitive' } },
                ],
              },
            },
          },
        }),
      );
      expect(result).toEqual({
        items: [
          expect.objectContaining({
            slug: 'coupe-de-printemps',
            // No organizing club linked: no organizer line on the card.
            organizerName: null,
          }),
        ],
        total: 1,
      });
    });

    it("shows the organizing club's name, never the creating account's", async () => {
      const clubDirectory = {
        namesForExternalIds: jest
          .fn()
          .mockResolvedValue(
            new Map([['club:rugby:us-valreas', 'U S Valreassienne Rugby']]),
          ),
      };
      const clubService = new TournamentsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        revenueCatService as unknown as RevenueCatService,
        createConfigServiceMock(),
        organizationsService as unknown as OrganizationsService,
        mailService as unknown as MailService,
        undefined,
        clubDirectory as unknown as ClubDirectoryService,
      );
      prisma.tournament.findMany.mockResolvedValue([
        tournamentFixture({
          id: 't-club',
          status: TournamentStatus.PUBLISHED,
          organizerClubId: 'club:rugby:us-valreas',
          venues: [],
          organization: { name: 'ES Milloise' },
        }),
        tournamentFixture({
          id: 't-unknown-club',
          status: TournamentStatus.PUBLISHED,
          organizerClubId: 'siren:123456789',
          venues: [],
          organization: { name: 'ES Milloise' },
        }),
        tournamentFixture({
          id: 't-no-club',
          status: TournamentStatus.PUBLISHED,
          venues: [],
          organization: { name: 'Ada Tournaments' },
        }),
      ]);
      prisma.tournament.count.mockResolvedValue(3);

      const result = await clubService.searchPublished({
        page: 1,
        pageSize: 20,
      });

      expect(clubDirectory.namesForExternalIds).toHaveBeenCalledWith([
        'club:rugby:us-valreas',
        'siren:123456789',
      ]);
      expect(result.items.map((item) => item.organizerName)).toEqual([
        'U S Valreassienne Rugby',
        null,
        null,
      ]);
    });

    it('adds the À venir / Passés window when asked', async () => {
      prisma.tournament.findMany.mockResolvedValue([]);
      prisma.tournament.count.mockResolvedValue(0);

      await service.searchPublished({ time: 'past', page: 1, pageSize: 20 });

      const { where } = (
        prisma.tournament.findMany.mock.calls[0] as [
          { where: { AND: unknown[] } },
        ]
      )[0];
      expect(where.AND).toEqual([
        {
          OR: [
            { endDate: { lt: expect.any(Date) as Date } },
            { endDate: null, startDate: { lt: expect.any(Date) as Date } },
          ],
        },
      ]);
    });

    // The matching set is sorted chronologically, then paged in memory.
    const dated = (count: number) =>
      Array.from({ length: count }, (_, i) =>
        tournamentFixture({
          id: `t-${i}`,
          slug: `t-${i}`,
          status: TournamentStatus.PUBLISHED,
          startDate: new Date(Date.UTC(2099, 0, 1 + i)),
          endDate: null,
          venues: [],
        }),
      );

    it('pages the sorted list ((page - 1) * pageSize) and reports the unpaginated total', async () => {
      prisma.tournament.findMany.mockResolvedValue(dated(45).reverse());

      const result = await service.searchPublished({ page: 3, pageSize: 20 });

      expect(result.total).toBe(45);
      expect(result.items.map((item) => item.slug)).toEqual([
        't-40',
        't-41',
        't-42',
        't-43',
        't-44',
      ]);
    });

    it('caps pageSize at 50 regardless of what is requested', async () => {
      prisma.tournament.findMany.mockResolvedValue(dated(60));

      const result = await service.searchPublished({ page: 1, pageSize: 500 });

      expect(result.items).toHaveLength(50);
    });
  });
});
