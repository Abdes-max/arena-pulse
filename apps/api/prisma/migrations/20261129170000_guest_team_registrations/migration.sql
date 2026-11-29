ALTER TABLE "User" ADD COLUMN "needsFirstPassword" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Registration"
  ALTER COLUMN "userId" DROP NOT NULL,
  ADD COLUMN "guestClaimTokenHash" TEXT,
  ADD COLUMN "guestClaimExpiresAt" TIMESTAMP(3);

CREATE INDEX "Registration_managerEmail_idx" ON "Registration"("managerEmail");
CREATE INDEX "Registration_guestClaimTokenHash_idx" ON "Registration"("guestClaimTokenHash");
