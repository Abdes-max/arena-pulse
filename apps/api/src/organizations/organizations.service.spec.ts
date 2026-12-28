import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type Stripe from 'stripe';
import {
  OrganizationRole,
  OrganizationSubscriptionStatus,
} from '../../generated/prisma/client';
import { MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { StripeService } from '../payments/stripe.service';
import { RevenueCatService } from '../payments/revenuecat.service';
import {
  OrganizationsService,
  subscriptionBilledBy,
} from './organizations.service';

type PrismaMock = {
  organization: { findUnique: jest.Mock; updateMany: jest.Mock };
  tournamentPublicationOrder: { findFirst: jest.Mock; groupBy: jest.Mock };
  organizationMember: {
    findUnique: jest.Mock;
    findMany: jest.Mock;
    update: jest.Mock;
    delete: jest.Mock;
    count: jest.Mock;
  };
  organizationSubscription: {
    findFirst: jest.Mock;
    findMany: jest.Mock;
    findUnique: jest.Mock;
    create: jest.Mock;
    update: jest.Mock;
    count: jest.Mock;
  };
};

function createPrismaMock(): PrismaMock {
  return {
    organization: { findUnique: jest.fn(), updateMany: jest.fn() },
    tournamentPublicationOrder: { findFirst: jest.fn(), groupBy: jest.fn() },
    organizationMember: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      count: jest.fn(),
    },
    organizationSubscription: {
      findFirst: jest.fn(),
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
  };
}

// Deliberately untyped, same rationale as tournaments.service.spec.ts.
function createMailServiceMock() {
  return {
    sendInvitationEmail: jest.fn().mockResolvedValue(undefined),
    sendAccountCreatedEmail: jest.fn().mockResolvedValue(undefined),
    sendPublicationReceiptEmail: jest.fn().mockResolvedValue(undefined),
    sendSubscriptionReceiptEmail: jest.fn().mockResolvedValue(undefined),
  };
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

// Deliberately untyped, same rationale as tournaments.service.spec.ts.
function createStripeServiceMock() {
  return {
    createCheckoutSession: jest.fn().mockResolvedValue({
      id: 'cs_test_subscription_123',
      url: 'https://checkout.stripe.example/cs_test_subscription_123',
    }),
    constructWebhookEvent: jest.fn(),
    retrieveCheckoutSession: jest.fn(),
    retrieveCoupon: jest.fn().mockResolvedValue({
      id: 'coupon_launch50',
      valid: true,
      percent_off: 50,
      max_redemptions: 50,
      times_redeemed: 0,
    }),
  };
}

// Unused by every pre-existing test here (none of them exercise the iOS IAP
// path) -- just enough of RevenueCatService's shape for the constructor
// call below to type-check.
function createRevenueCatServiceMock() {
  return {
    parseWebhookEvent: jest.fn(),
    fetchSubscriber: jest.fn(),
    fetchSubscriberUntil: jest.fn(),
  };
}

function checkoutCompletedEvent(sessionId: string): Stripe.Event {
  return {
    type: 'checkout.session.completed',
    data: { object: { id: sessionId, payment_intent: 'pi_123' } },
  } as unknown as Stripe.Event;
}

describe('OrganizationsService', () => {
  let prisma: PrismaMock;
  let stripeService: ReturnType<typeof createStripeServiceMock>;
  let revenueCatService: ReturnType<typeof createRevenueCatServiceMock>;
  let mailService: ReturnType<typeof createMailServiceMock>;
  let service: OrganizationsService;

  beforeEach(() => {
    prisma = createPrismaMock();
    stripeService = createStripeServiceMock();
    revenueCatService = createRevenueCatServiceMock();
    mailService = createMailServiceMock();
    // Default: not suspended -- assertNotSuspended() (called at the top of
    // subscribe()) reads this for every test unless overridden.
    prisma.organization.findUnique.mockResolvedValue({
      id: 'org-1',
      suspendedAt: null,
    });
    service = new OrganizationsService(
      prisma as unknown as PrismaService,
      stripeService as unknown as StripeService,
      revenueCatService as unknown as RevenueCatService,
      createConfigServiceMock(),
      mailService as unknown as MailService,
    );
  });

  it('rejects changing an unknown member (or one from another org)', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue(null);
    await expect(
      service.changeRole('org-1', 'member-1', OrganizationRole.ORG_MEMBER),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.organizationMember.findUnique.mockResolvedValue({
      organizationId: 'org-2',
      role: OrganizationRole.ORG_ADMIN,
    });
    await expect(
      service.changeRole('org-1', 'member-1', OrganizationRole.ORG_MEMBER),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('blocks demoting the last admin', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue({
      id: 'member-1',
      organizationId: 'org-1',
      role: OrganizationRole.ORG_ADMIN,
    });
    prisma.organizationMember.count.mockResolvedValue(0);

    await expect(
      service.changeRole('org-1', 'member-1', OrganizationRole.ORG_MEMBER),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.organizationMember.update).not.toHaveBeenCalled();
  });

  it('allows demoting an admin when another admin remains', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue({
      id: 'member-1',
      organizationId: 'org-1',
      role: OrganizationRole.ORG_ADMIN,
    });
    prisma.organizationMember.count.mockResolvedValue(1);
    prisma.organizationMember.update.mockResolvedValue({
      userId: 'user-1',
      role: OrganizationRole.ORG_MEMBER,
    });

    const result = await service.changeRole(
      'org-1',
      'member-1',
      OrganizationRole.ORG_MEMBER,
    );
    expect(result).toEqual({
      userId: 'user-1',
      role: OrganizationRole.ORG_MEMBER,
    });
  });

  it('blocks removing the last admin', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue({
      id: 'member-1',
      organizationId: 'org-1',
      role: OrganizationRole.ORG_ADMIN,
    });
    prisma.organizationMember.count.mockResolvedValue(0);

    await expect(
      service.removeMember('org-1', 'member-1'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.organizationMember.delete).not.toHaveBeenCalled();
  });

  it('allows removing a non-admin member freely', async () => {
    prisma.organizationMember.findUnique.mockResolvedValue({
      id: 'member-2',
      organizationId: 'org-1',
      role: OrganizationRole.ORG_MEMBER,
    });

    await service.removeMember('org-1', 'member-2');
    expect(prisma.organizationMember.count).not.toHaveBeenCalled();
    expect(prisma.organizationMember.delete).toHaveBeenCalledWith({
      where: { id: 'member-2' },
    });
  });

  it('getAdminEmails returns only ORG_ADMIN emails', async () => {
    prisma.organizationMember.findMany.mockResolvedValue([
      { user: { email: 'admin@example.com' } },
    ]);

    const emails = await service.getAdminEmails('org-1');

    expect(emails).toEqual(['admin@example.com']);
    expect(prisma.organizationMember.findMany).toHaveBeenCalledWith({
      where: { organizationId: 'org-1', role: OrganizationRole.ORG_ADMIN },
      include: { user: true },
    });
  });

  describe('assertNotSuspended', () => {
    it('rejects a suspended organization and passes through an active one', async () => {
      prisma.organization.findUnique.mockResolvedValueOnce({
        id: 'org-1',
        suspendedAt: new Date('2026-08-15'),
      });
      await expect(service.assertNotSuspended('org-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );

      prisma.organization.findUnique.mockResolvedValueOnce({
        id: 'org-1',
        suspendedAt: null,
      });
      await expect(
        service.assertNotSuspended('org-1'),
      ).resolves.toBeUndefined();
    });

    it('subscribe() rejects for a suspended organization before checking for an existing subscription', async () => {
      prisma.organization.findUnique.mockResolvedValue({
        id: 'org-1',
        suspendedAt: new Date('2026-08-15'),
      });

      await expect(service.subscribe('org-1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(prisma.organizationSubscription.findFirst).not.toHaveBeenCalled();
    });
  });

  describe('annual subscription', () => {
    it('hasActiveSubscription is false with no row and true with an unexpired ACTIVE row', async () => {
      prisma.organizationSubscription.findFirst.mockResolvedValueOnce(null);
      expect(await service.hasActiveSubscription('org-1')).toBe(false);

      prisma.organizationSubscription.findFirst.mockResolvedValueOnce({
        id: 'sub-1',
      });
      expect(await service.hasActiveSubscription('org-1')).toBe(true);
    });

    it('subscribe activates immediately without a checkout session when the price is 0', async () => {
      prisma.organizationSubscription.findFirst.mockResolvedValue(null); // hasActiveSubscription check
      const expiresAt = new Date('2027-08-13');
      prisma.organizationSubscription.create.mockResolvedValue({
        id: 'sub-1',
        status: OrganizationSubscriptionStatus.ACTIVE,
        expiresAt,
      });

      const result = await service.subscribe('org-1');

      expect(result).toEqual({ status: 'ACTIVE', expiresAt });
      expect(stripeService.createCheckoutSession).not.toHaveBeenCalled();
      const [[createCall]] = prisma.organizationSubscription.create.mock
        .calls as [[{ data: { status: string; amountCents: number } }]];
      expect(createCall.data.status).toBe(
        OrganizationSubscriptionStatus.ACTIVE,
      );
      expect(createCall.data.amountCents).toBe(0);
    });

    it('subscribe creates a Stripe checkout session and a PENDING_PAYMENT row when the price is positive', async () => {
      const paidService = new OrganizationsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        createRevenueCatServiceMock() as unknown as RevenueCatService,
        createConfigServiceMock({
          ORGANIZATION_ANNUAL_SUBSCRIPTION_PRICE_CENTS: '20000',
        }),
        mailService as unknown as MailService,
      );
      prisma.organizationSubscription.findFirst.mockResolvedValue(null);
      prisma.organizationSubscription.create.mockResolvedValue({
        id: 'sub-1',
      });

      const result = await paidService.subscribe('org-1');

      expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
        expect.objectContaining({
          amountCents: 20000,
          currency: 'eur',
          // Lets an organizer redeem a launch-offer coupon on Stripe's own
          // checkout page -- see stripe.service.ts's
          // CreateCheckoutSessionParams.allowPromotionCodes.
          allowPromotionCodes: true,
        }),
      );
      expect(result).toEqual({
        status: 'PENDING_PAYMENT',
        checkoutUrl: 'https://checkout.stripe.example/cs_test_subscription_123',
      });
      expect(prisma.organizationSubscription.update).toHaveBeenCalledWith({
        where: { id: 'sub-1' },
        data: {
          stripeCheckoutSessionId: 'cs_test_subscription_123',
          launchDiscount: false,
        },
      });
    });

    it('subscribe rejects when the organization already has an active subscription', async () => {
      prisma.organizationSubscription.findFirst.mockResolvedValue({
        id: 'sub-existing',
      });

      await expect(service.subscribe('org-1')).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.organizationSubscription.create).not.toHaveBeenCalled();
    });

    it('handleSubscriptionStripeEvent activates a matching PENDING_PAYMENT row', async () => {
      prisma.organizationSubscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        status: OrganizationSubscriptionStatus.PENDING_PAYMENT,
      });
      prisma.organizationSubscription.update.mockResolvedValue({
        organizationId: 'org-1',
        amountCents: 20000,
        currency: 'eur',
        expiresAt: new Date('2027-08-14'),
      });
      // Not asserted on here (see the next test for that) -- just needs to
      // not throw now that the beforeEach default makes
      // sendSubscriptionReceipt's organization.findUnique() succeed and
      // fall through to getAdminEmails().
      prisma.organizationMember.findMany.mockResolvedValue([]);

      await service.handleSubscriptionStripeEvent(
        checkoutCompletedEvent('cs_test_subscription_123'),
      );

      expect(prisma.organizationSubscription.update).toHaveBeenCalledTimes(1);
      const [[updateCall]] = prisma.organizationSubscription.update.mock
        .calls as [
        [{ data: { status: string; stripePaymentIntentId: string } }],
      ];
      expect(updateCall.data.status).toBe(
        OrganizationSubscriptionStatus.ACTIVE,
      );
      expect(updateCall.data.stripePaymentIntentId).toBe('pi_123');
    });

    it('handleSubscriptionStripeEvent emails every org admin a receipt', async () => {
      const expiresAt = new Date('2027-08-14');
      prisma.organizationSubscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        status: OrganizationSubscriptionStatus.PENDING_PAYMENT,
      });
      prisma.organizationSubscription.update.mockResolvedValue({
        organizationId: 'org-1',
        amountCents: 20000,
        currency: 'eur',
        expiresAt,
      });
      prisma.organization.findUnique.mockResolvedValue({
        id: 'org-1',
        name: 'Ada Tournaments',
      });
      prisma.organizationMember.findMany.mockResolvedValue([
        { user: { email: 'admin1@example.com' } },
        { user: { email: 'admin2@example.com' } },
      ]);

      await service.handleSubscriptionStripeEvent(
        checkoutCompletedEvent('cs_test_subscription_123'),
      );

      expect(mailService.sendSubscriptionReceiptEmail).toHaveBeenCalledTimes(2);
      expect(mailService.sendSubscriptionReceiptEmail).toHaveBeenCalledWith(
        'admin1@example.com',
        'Ada Tournaments',
        20000,
        'eur',
        expiresAt,
        'fr',
      );
    });

    it('handleSubscriptionStripeEvent still activates the subscription even if the receipt email fails', async () => {
      prisma.organizationSubscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        status: OrganizationSubscriptionStatus.PENDING_PAYMENT,
      });
      prisma.organizationSubscription.update.mockResolvedValue({
        organizationId: 'org-1',
        amountCents: 20000,
        currency: 'eur',
        expiresAt: new Date('2027-08-14'),
      });
      prisma.organization.findUnique.mockResolvedValue({
        id: 'org-1',
        name: 'Ada Tournaments',
      });
      prisma.organizationMember.findMany.mockResolvedValue([
        { user: { email: 'admin1@example.com' } },
      ]);
      mailService.sendSubscriptionReceiptEmail.mockRejectedValue(
        new Error('SMTP unreachable'),
      );

      await expect(
        service.handleSubscriptionStripeEvent(
          checkoutCompletedEvent('cs_test_subscription_123'),
        ),
      ).resolves.toBeUndefined();
    });

    it("handleSubscriptionStripeEvent is a no-op for an unknown session (e.g. a tournament publication's)", async () => {
      prisma.organizationSubscription.findUnique.mockResolvedValue(null);

      await service.handleSubscriptionStripeEvent(
        checkoutCompletedEvent('cs_not_ours'),
      );

      expect(prisma.organizationSubscription.update).not.toHaveBeenCalled();
    });

    it('handleSubscriptionStripeEvent is a no-op for an already-ACTIVE row (retried webhook)', async () => {
      prisma.organizationSubscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        status: OrganizationSubscriptionStatus.ACTIVE,
      });

      await service.handleSubscriptionStripeEvent(
        checkoutCompletedEvent('cs_test_subscription_123'),
      );

      expect(prisma.organizationSubscription.update).not.toHaveBeenCalled();
    });

    it('confirmSubscriptionPayment is a silent no-op when no subscription matches the session id', async () => {
      prisma.organizationSubscription.findUnique.mockResolvedValue(null);
      prisma.organizationSubscription.findFirst.mockResolvedValue(null);

      const result = await service.confirmSubscriptionPayment(
        'org-1',
        'cs_not_ours',
      );

      expect(stripeService.retrieveCheckoutSession).not.toHaveBeenCalled();
      expect(result.status).toBe('NONE');
    });

    it('confirmSubscriptionPayment is a silent no-op when the subscription belongs to a different organization', async () => {
      prisma.organizationSubscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        organizationId: 'other-org',
        status: OrganizationSubscriptionStatus.PENDING_PAYMENT,
      });
      prisma.organizationSubscription.findFirst.mockResolvedValue(null);

      await service.confirmSubscriptionPayment(
        'org-1',
        'cs_test_subscription_123',
      );

      expect(stripeService.retrieveCheckoutSession).not.toHaveBeenCalled();
    });

    it('confirmSubscriptionPayment does not apply the session when Stripe reports it is not yet paid', async () => {
      prisma.organizationSubscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        organizationId: 'org-1',
        status: OrganizationSubscriptionStatus.PENDING_PAYMENT,
      });
      prisma.organizationSubscription.findFirst.mockResolvedValue(null);
      stripeService.retrieveCheckoutSession.mockResolvedValue({
        id: 'cs_test_subscription_123',
        payment_status: 'unpaid',
      });

      await service.confirmSubscriptionPayment(
        'org-1',
        'cs_test_subscription_123',
      );

      expect(prisma.organizationSubscription.update).not.toHaveBeenCalled();
    });

    it('confirmSubscriptionPayment retrieves the session from Stripe and activates it when paid', async () => {
      prisma.organizationSubscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        organizationId: 'org-1',
        status: OrganizationSubscriptionStatus.PENDING_PAYMENT,
      });
      stripeService.retrieveCheckoutSession.mockResolvedValue({
        id: 'cs_test_subscription_123',
        payment_status: 'paid',
        payment_intent: 'pi_123',
      });
      const expiresAt = new Date('2027-08-14');
      prisma.organizationSubscription.update.mockResolvedValue({
        organizationId: 'org-1',
        amountCents: 20000,
        currency: 'eur',
        expiresAt,
      });
      prisma.organizationMember.findMany.mockResolvedValue([]);
      prisma.organizationSubscription.findFirst.mockResolvedValueOnce({
        organizationId: 'org-1',
        status: OrganizationSubscriptionStatus.ACTIVE,
        startsAt: new Date('2026-08-14'),
        expiresAt,
      });

      const result = await service.confirmSubscriptionPayment(
        'org-1',
        'cs_test_subscription_123',
      );

      expect(stripeService.retrieveCheckoutSession).toHaveBeenCalledWith(
        'cs_test_subscription_123',
      );
      expect(prisma.organizationSubscription.update).toHaveBeenCalled();
      expect(result.status).toBe('ACTIVE');
    });

    it('confirmSubscriptionPayment records the actual (post-discount) amount Stripe charged, not the pre-discount ask', async () => {
      prisma.organizationSubscription.findUnique.mockResolvedValue({
        id: 'sub-1',
        organizationId: 'org-1',
        status: OrganizationSubscriptionStatus.PENDING_PAYMENT,
        // Pre-discount price the row was created with at checkout-session
        // creation time (subscribe()) -- a coupon redeemed on Stripe's
        // checkout page means the actual charge, below, is lower.
        amountCents: 20000,
      });
      stripeService.retrieveCheckoutSession.mockResolvedValue({
        id: 'cs_test_subscription_123',
        payment_status: 'paid',
        payment_intent: 'pi_123',
        // A 30%-off launch-offer coupon applied at checkout.
        amount_total: 14000,
      });
      prisma.organizationSubscription.update.mockResolvedValue({
        organizationId: 'org-1',
        amountCents: 14000,
        currency: 'eur',
        expiresAt: new Date('2027-08-14'),
      });
      prisma.organizationMember.findMany.mockResolvedValue([]);
      prisma.organizationSubscription.findFirst.mockResolvedValueOnce({
        organizationId: 'org-1',
        status: OrganizationSubscriptionStatus.ACTIVE,
        startsAt: new Date('2026-08-14'),
        expiresAt: new Date('2027-08-14'),
      });

      await service.confirmSubscriptionPayment(
        'org-1',
        'cs_test_subscription_123',
      );

      const [[updateCall]] = prisma.organizationSubscription.update.mock
        .calls as [[{ data: { amountCents: number } }]];
      expect(updateCall.data.amountCents).toBe(14000);
    });

    it('getSubscriptionStatus reports ACTIVE, then PENDING_PAYMENT, then NONE', async () => {
      prisma.organizationSubscription.findFirst.mockResolvedValueOnce({
        status: OrganizationSubscriptionStatus.ACTIVE,
        startsAt: new Date('2026-08-13'),
        expiresAt: new Date('2027-08-13'),
        revenueCatTransactionId: null,
      });
      expect(await service.getSubscriptionStatus('org-1')).toMatchObject({
        status: 'ACTIVE',
        billedBy: 'STRIPE',
      });

      prisma.organizationSubscription.findFirst
        .mockResolvedValueOnce(null) // no active row
        .mockResolvedValueOnce({
          status: OrganizationSubscriptionStatus.PENDING_PAYMENT,
          amountCents: 20000,
          currency: 'eur',
        });
      expect(await service.getSubscriptionStatus('org-1')).toMatchObject({
        status: 'PENDING_PAYMENT',
        amountCents: 20000,
      });
      // An abandoned checkout (> 24 h, Stripe session expired) is not pending.
      const calls = prisma.organizationSubscription.findFirst.mock
        .calls as unknown as [{ where: { createdAt?: { gt?: unknown } } }][];
      const pendingQuery = calls[calls.length - 1][0];
      expect(pendingQuery.where.createdAt?.gt).toBeInstanceOf(Date);

      prisma.organizationSubscription.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      // No launch coupon configured here: no discount to show.
      expect(await service.getSubscriptionStatus('org-1')).toEqual({
        status: 'NONE',
        launchDiscount: null,
      });
    });

    it('subscriptionBilledBy tells Stripe, the App Store and Google Play apart', () => {
      expect(subscriptionBilledBy(null)).toBe('STRIPE');
      expect(subscriptionBilledBy('2000000123456789')).toBe('APP_STORE');
      expect(subscriptionBilledBy('GPA.3301-1234-5678-90123')).toBe(
        'GOOGLE_PLAY',
      );
    });

    it('listSubscriptionHistory scopes the query to the given organization and maps every row', async () => {
      const paidAt = new Date('2026-08-01');
      prisma.organizationSubscription.findMany.mockResolvedValue([
        {
          id: 'sub-1',
          status: OrganizationSubscriptionStatus.ACTIVE,
          amountCents: 20000,
          currency: 'eur',
          startsAt: paidAt,
          expiresAt: new Date('2027-08-01'),
          createdAt: paidAt,
          paidAt,
        },
      ]);

      const history = await service.listSubscriptionHistory('org-1');

      expect(prisma.organizationSubscription.findMany).toHaveBeenCalledWith({
        where: { organizationId: 'org-1' },
        orderBy: { createdAt: 'desc' },
      });
      expect(history).toEqual([
        {
          id: 'sub-1',
          status: OrganizationSubscriptionStatus.ACTIVE,
          amountCents: 20000,
          currency: 'eur',
          startsAt: paidAt,
          expiresAt: new Date('2027-08-01'),
          createdAt: paidAt,
          paidAt,
        },
      ]);
    });

    // Regression coverage for the 2026-09-29 App Review rejection under
    // Guideline 2.1(b) ("Could not confirm your subscription") -- see
    // RevenueCatService.fetchSubscriberUntil's own doc comment for the full
    // story (RevenueCat's brief read-after-write lag after a StoreKit
    // purchase). These tests only check this method wires
    // fetchSubscriberUntil correctly (predicate, transaction id, expiry);
    // the retry loop itself is covered in revenuecat.service.spec.ts.
    describe('confirmSubscriptionPaymentViaIap', () => {
      it('rejects without calling RevenueCat when the organization already has an active subscription', async () => {
        prisma.organizationSubscription.findFirst.mockResolvedValue({
          id: 'sub-existing',
        });

        await expect(
          service.confirmSubscriptionPaymentViaIap('org-1', 'user-1'),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(revenueCatService.fetchSubscriberUntil).not.toHaveBeenCalled();
      });

      it("rejects when RevenueCat never reports a matching, non-refunded subscription (fetchSubscriberUntil's own attempts exhausted)", async () => {
        prisma.organizationSubscription.findFirst.mockResolvedValue(null); // hasActiveSubscription check
        revenueCatService.fetchSubscriberUntil.mockResolvedValue({
          original_app_user_id: 'user-1',
          non_subscriptions: {},
          subscriptions: {},
        });

        await expect(
          service.confirmSubscriptionPaymentViaIap('org-1', 'user-1'),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.organizationSubscription.create).not.toHaveBeenCalled();
      });

      it('rejects a refunded subscription entry the same as a missing one', async () => {
        prisma.organizationSubscription.findFirst.mockResolvedValue(null);
        revenueCatService.fetchSubscriberUntil.mockResolvedValue({
          original_app_user_id: 'user-1',
          non_subscriptions: {},
          subscriptions: {
            annual_subscription: {
              expires_date: '2027-01-01',
              purchase_date: '2026-01-01',
              store: 'app_store',
              store_transaction_id: 'txn-1',
              is_sandbox: true,
              unsubscribe_detected_at: null,
              refunded_at: '2026-01-02',
            },
          },
        });

        await expect(
          service.confirmSubscriptionPaymentViaIap('org-1', 'user-1'),
        ).rejects.toBeInstanceOf(ConflictException);
      });

      it('activates the subscription once RevenueCat reports a matching, unexpired entry', async () => {
        prisma.organizationSubscription.findFirst.mockResolvedValue(null);
        prisma.organizationSubscription.findUnique.mockResolvedValue(null); // applyPaidSubscriptionViaIap's own dedupe check
        const expiresAt = new Date('2027-01-01');
        revenueCatService.fetchSubscriberUntil.mockResolvedValue({
          original_app_user_id: 'user-1',
          non_subscriptions: {},
          subscriptions: {
            annual_subscription: {
              expires_date: expiresAt.toISOString(),
              purchase_date: '2026-01-01',
              store: 'app_store',
              store_transaction_id: 'txn-1',
              is_sandbox: true,
              unsubscribe_detected_at: null,
              refunded_at: null,
            },
          },
        });
        prisma.organizationSubscription.create.mockResolvedValue({
          id: 'sub-1',
          organizationId: 'org-1',
        });
        prisma.organizationMember.findMany.mockResolvedValue([]);

        await service.confirmSubscriptionPaymentViaIap('org-1', 'user-1');

        expect(revenueCatService.fetchSubscriberUntil).toHaveBeenCalledWith(
          'user-1',
          expect.any(Function),
        );
        // Confirms the isReady predicate passed to fetchSubscriberUntil
        // actually reflects this method's own acceptance rule (present,
        // not refunded, has an expiry) rather than e.g. always true.
        const [, isReady] = revenueCatService.fetchSubscriberUntil.mock
          .calls[0] as [string, (s: unknown) => boolean];
        expect(isReady({ subscriptions: {}, non_subscriptions: {} })).toBe(
          false,
        );
        expect(
          isReady({
            subscriptions: {
              annual_subscription: { expires_date: null, refunded_at: null },
            },
            non_subscriptions: {},
          }),
        ).toBe(false);

        expect(prisma.organizationSubscription.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            organizationId: 'org-1',
            status: OrganizationSubscriptionStatus.ACTIVE,
            revenueCatTransactionId: 'txn-1',
            expiresAt,
          }) as unknown,
        });
      });

      it('accepts a Google Play subscription keyed "<id>:<basePlanId>"', async () => {
        prisma.organizationSubscription.findFirst.mockResolvedValue(null);
        prisma.organizationSubscription.findUnique.mockResolvedValue(null);
        const expiresAt = new Date('2027-06-01');
        revenueCatService.fetchSubscriberUntil.mockResolvedValue({
          original_app_user_id: 'user-1',
          non_subscriptions: {},
          subscriptions: {
            'annual_subscription:annual': {
              expires_date: expiresAt.toISOString(),
              purchase_date: '2026-06-01',
              store: 'play_store',
              store_transaction_id: 'GPA.1234',
              is_sandbox: true,
              unsubscribe_detected_at: null,
              refunded_at: null,
            },
          },
        });
        prisma.organizationSubscription.create.mockResolvedValue({
          id: 'sub-1',
          organizationId: 'org-1',
        });
        prisma.organizationMember.findMany.mockResolvedValue([]);

        await service.confirmSubscriptionPaymentViaIap('org-1', 'user-1');

        expect(prisma.organizationSubscription.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            revenueCatTransactionId: 'GPA.1234',
            expiresAt,
          }) as unknown,
        });
      });

      it('rejects an entry RevenueCat reports as already expired', async () => {
        prisma.organizationSubscription.findFirst.mockResolvedValue(null);
        revenueCatService.fetchSubscriberUntil.mockResolvedValue({
          original_app_user_id: 'user-1',
          non_subscriptions: {},
          subscriptions: {
            annual_subscription: {
              expires_date: '2020-01-01', // well in the past
              purchase_date: '2019-01-01',
              store: 'app_store',
              store_transaction_id: 'txn-1',
              is_sandbox: true,
              unsubscribe_detected_at: null,
              refunded_at: null,
            },
          },
        });

        await expect(
          service.confirmSubscriptionPaymentViaIap('org-1', 'user-1'),
        ).rejects.toBeInstanceOf(ConflictException);
        expect(prisma.organizationSubscription.create).not.toHaveBeenCalled();
      });
    });
  });

  describe('launch promo', () => {
    function promoService(overrides: Record<string, string> = {}) {
      return new OrganizationsService(
        prisma as unknown as PrismaService,
        stripeService as unknown as StripeService,
        createRevenueCatServiceMock() as unknown as RevenueCatService,
        createConfigServiceMock({
          ORGANIZATION_ANNUAL_SUBSCRIPTION_PRICE_CENTS: '15900',
          STRIPE_LAUNCH_SUBSCRIPTION_COUPON_ID: 'coupon_launch50',
          ...overrides,
        }),
        mailService as unknown as MailService,
      );
    }

    it('redeems the code case-insensitively, once per organization', async () => {
      prisma.organization.findUnique.mockResolvedValue({
        id: 'org-1',
        suspendedAt: null,
        launchPromoRedeemedAt: new Date(),
      });
      prisma.tournamentPublicationOrder.groupBy.mockResolvedValue([
        { tournamentId: 't-1' },
      ]);

      const status = await promoService().redeemLaunchPromo(
        'org-1',
        ' tournarena2026 ',
      );

      const [[updateCall]] = prisma.organization.updateMany.mock.calls as [
        [{ where: unknown; data: { launchPromoRedeemedAt: unknown } }],
      ];
      expect(updateCall.where).toEqual({
        id: 'org-1',
        launchPromoRedeemedAt: null,
      });
      expect(updateCall.data.launchPromoRedeemedAt).toBeInstanceOf(Date);
      expect(status).toEqual({
        redeemed: true,
        freeTournamentsTotal: 3,
        freeTournamentsRemaining: 2,
        subscriptionDiscountPercent: 50,
      });
    });

    it('rejects a wrong code', async () => {
      await expect(
        promoService().redeemLaunchPromo('org-1', 'NOPE'),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.organization.updateMany).not.toHaveBeenCalled();
    });

    it('rejects the right code once LAUNCH_PROMO_ENDS_AT has passed', async () => {
      await expect(
        promoService({
          LAUNCH_PROMO_ENDS_AT: '2020-01-01T00:00:00Z',
        }).redeemLaunchPromo('org-1', 'TOURNARENA2026'),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    describe('launchPromoCoversTournament', () => {
      it('is false when the organization never redeemed the code', async () => {
        prisma.organization.findUnique.mockResolvedValue({
          launchPromoRedeemedAt: null,
        });

        await expect(
          promoService().launchPromoCoversTournament('org-1', 't-9'),
        ).resolves.toBe(false);
      });

      it('covers a new tournament while free slots remain', async () => {
        prisma.organization.findUnique.mockResolvedValue({
          launchPromoRedeemedAt: new Date(),
        });
        prisma.tournamentPublicationOrder.findFirst.mockResolvedValue(null);
        prisma.tournamentPublicationOrder.groupBy.mockResolvedValue([
          { tournamentId: 't-1' },
          { tournamentId: 't-2' },
        ]);

        await expect(
          promoService().launchPromoCoversTournament('org-1', 't-3'),
        ).resolves.toBe(true);
      });

      it('refuses a 4th tournament once the 3 free slots are used', async () => {
        prisma.organization.findUnique.mockResolvedValue({
          launchPromoRedeemedAt: new Date(),
        });
        prisma.tournamentPublicationOrder.findFirst.mockResolvedValue(null);
        prisma.tournamentPublicationOrder.groupBy.mockResolvedValue([
          { tournamentId: 't-1' },
          { tournamentId: 't-2' },
          { tournamentId: 't-3' },
        ]);

        await expect(
          promoService().launchPromoCoversTournament('org-1', 't-4'),
        ).resolves.toBe(false);
      });

      it('keeps covering top-ups of a tournament that already used a slot', async () => {
        prisma.organization.findUnique.mockResolvedValue({
          launchPromoRedeemedAt: new Date(),
        });
        prisma.tournamentPublicationOrder.findFirst.mockResolvedValue({
          id: 'order-promo-1',
        });

        await expect(
          promoService().launchPromoCoversTournament('org-1', 't-1'),
        ).resolves.toBe(true);
        expect(
          prisma.tournamentPublicationOrder.groupBy,
        ).not.toHaveBeenCalled();
      });
    });

    describe('subscribe', () => {
      beforeEach(() => {
        prisma.organizationSubscription.findFirst.mockResolvedValue(null);
        prisma.organizationSubscription.create.mockResolvedValue({
          id: 'sub-1',
        });
      });

      it('applies the launch coupon automatically, with no code redeemed', async () => {
        prisma.organization.findUnique.mockResolvedValue({
          id: 'org-1',
          suspendedAt: null,
          launchPromoRedeemedAt: null,
        });

        await promoService().subscribe('org-1');

        expect(stripeService.createCheckoutSession).toHaveBeenCalledTimes(1);
        expect(stripeService.createCheckoutSession).toHaveBeenCalledWith(
          expect.objectContaining({
            amountCents: 15900,
            couponId: 'coupon_launch50',
          }),
        );
        const [[updateCall]] = prisma.organizationSubscription.update.mock
          .calls as [[{ data: { launchDiscount?: boolean } }]];
        expect(updateCall.data.launchDiscount).toBe(true);
      });

      it('falls back to the regular price when Stripe refuses the coupon (50 redemptions reached)', async () => {
        prisma.organization.findUnique.mockResolvedValue({
          id: 'org-1',
          suspendedAt: null,
          launchPromoRedeemedAt: new Date(),
        });
        stripeService.createCheckoutSession.mockRejectedValueOnce(
          new Error('Coupon max_redemptions reached'),
        );

        const result = await promoService().subscribe('org-1');

        expect(stripeService.createCheckoutSession).toHaveBeenCalledTimes(2);
        expect(
          (stripeService.createCheckoutSession.mock.calls as unknown[][])[1][0],
        ).not.toHaveProperty('couponId');
        expect(result).toMatchObject({ status: 'PENDING_PAYMENT' });
      });

      it('does not apply the coupon once it is no longer valid in Stripe', async () => {
        stripeService.retrieveCoupon.mockResolvedValueOnce({
          id: 'coupon_launch50',
          valid: false,
          percent_off: 50,
          max_redemptions: 50,
          times_redeemed: 50,
        });

        await promoService().subscribe('org-1');

        expect(
          (stripeService.createCheckoutSession.mock.calls as unknown[][])[0][0],
        ).not.toHaveProperty('couponId');
      });
    });

    describe('launchSubscriptionDiscount', () => {
      it('counts the Stripe redemptions and the store launch offers against the 50 places', async () => {
        stripeService.retrieveCoupon.mockResolvedValueOnce({
          id: 'coupon_launch50',
          valid: true,
          percent_off: 50,
          max_redemptions: 50,
          times_redeemed: 10,
        });
        prisma.organizationSubscription.count.mockResolvedValueOnce(5);

        await expect(
          promoService().launchSubscriptionDiscount(),
        ).resolves.toEqual({
          couponId: 'coupon_launch50',
          percent: 50,
          remaining: 35,
        });
        expect(prisma.organizationSubscription.count).toHaveBeenCalledWith({
          where: {
            launchDiscount: true,
            revenueCatTransactionId: { not: null },
          },
        });
      });

      it('is over once the places are all taken, Stripe and stores together', async () => {
        stripeService.retrieveCoupon.mockResolvedValueOnce({
          id: 'coupon_launch50',
          valid: true,
          percent_off: 50,
          max_redemptions: 50,
          times_redeemed: 45,
        });
        prisma.organizationSubscription.count.mockResolvedValueOnce(5);

        await expect(
          promoService().launchSubscriptionDiscount(),
        ).resolves.toBeNull();
      });

      it('is over after LAUNCH_PROMO_ENDS_AT, without asking Stripe', async () => {
        await expect(
          promoService({
            LAUNCH_PROMO_ENDS_AT: '2020-01-01T00:00:00Z',
          }).launchSubscriptionDiscount(),
        ).resolves.toBeNull();
        expect(stripeService.retrieveCoupon).not.toHaveBeenCalled();
      });

      it('is off when Stripe cannot be reached, and reads Stripe once per cache window', async () => {
        stripeService.retrieveCoupon.mockRejectedValueOnce(new Error('down'));
        const service = promoService();

        await expect(service.launchSubscriptionDiscount()).resolves.toBeNull();
        await expect(service.launchSubscriptionDiscount()).resolves.toBeNull();
        expect(stripeService.retrieveCoupon).toHaveBeenCalledTimes(1);
      });

      it('tells the store follow-up OVER (for good) from UNKNOWN (Stripe down)', async () => {
        await expect(
          promoService({
            LAUNCH_PROMO_ENDS_AT: '2020-01-01T00:00:00Z',
          }).launchOfferState(),
        ).resolves.toEqual({ state: 'OVER', discount: null });

        stripeService.retrieveCoupon.mockRejectedValueOnce(new Error('down'));
        await expect(promoService().launchOfferState()).resolves.toEqual({
          state: 'UNKNOWN',
          discount: null,
        });

        stripeService.retrieveCoupon.mockResolvedValueOnce({
          id: 'coupon_launch50',
          valid: false,
          percent_off: 50,
          max_redemptions: 50,
          times_redeemed: 50,
        });
        await expect(promoService().launchOfferState()).resolves.toEqual({
          state: 'OVER',
          discount: null,
        });
      });

      it('gives the apps the annual price before and after the discount', async () => {
        await expect(promoService().publicLaunchDiscount()).resolves.toEqual({
          percent: 50,
          remaining: 50,
          priceCents: 15900,
          discountedPriceCents: 7950,
          currency: 'eur',
        });
      });

      it('is off without a configured coupon', async () => {
        await expect(
          promoService({
            STRIPE_LAUNCH_SUBSCRIPTION_COUPON_ID: '',
          }).launchSubscriptionDiscount(),
        ).resolves.toBeNull();
      });
    });
  });
});
