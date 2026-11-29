CREATE TABLE "PendingGuestRegistration" (
  "id" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "categoryId" TEXT NOT NULL,
  "payload" JSONB NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PendingGuestRegistration_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PendingGuestRegistration_tokenHash_key" ON "PendingGuestRegistration"("tokenHash");
CREATE INDEX "PendingGuestRegistration_email_idx" ON "PendingGuestRegistration"("email");
