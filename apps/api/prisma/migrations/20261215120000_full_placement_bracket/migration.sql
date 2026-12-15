-- AlterTable
ALTER TABLE "KnockoutBracket" ADD COLUMN "fullPlacement" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Match" ADD COLUMN "placementBase" INTEGER NOT NULL DEFAULT 1;

-- Existing 3rd-place matches decide places 3-4.
UPDATE "Match" SET "placementBase" = 3 WHERE "isThirdPlaceMatch" = true;
