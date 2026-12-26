-- Welcome offer: the first 3 published tournaments of an organization are in
-- Grand format for free.
ALTER TABLE "Organization" ADD COLUMN "welcomeOffersUsed" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "TournamentPublicationOrder" ADD COLUMN "welcomeOffer" BOOLEAN NOT NULL DEFAULT false;

-- Tournaments already published (at least once) count toward the 3.
UPDATE "Organization" o
SET "welcomeOffersUsed" = LEAST(3, sub.n)
FROM (
  SELECT "organizationId", COUNT(*)::int AS n
  FROM "Tournament"
  WHERE "status" <> 'DRAFT'
  GROUP BY "organizationId"
) sub
WHERE sub."organizationId" = o."id";
