-- Annual subscriptions paid with the launch discount (Stripe coupon or the stores' launch offer).
ALTER TABLE "OrganizationSubscription" ADD COLUMN "launchDiscount" BOOLEAN NOT NULL DEFAULT false;
