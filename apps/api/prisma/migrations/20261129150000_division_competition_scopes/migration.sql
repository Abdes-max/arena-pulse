ALTER TABLE "Tournament"
ADD COLUMN "divisionsAsSeparateCompetitions" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "CompetitionPhase"
ADD COLUMN "divisionId" TEXT;

ALTER TABLE "CompetitionPhase"
ADD CONSTRAINT "CompetitionPhase_divisionId_fkey"
FOREIGN KEY ("divisionId") REFERENCES "Division"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DROP INDEX IF EXISTS "CompetitionPhase_categoryId_name_key";
CREATE INDEX "CompetitionPhase_categoryId_divisionId_idx"
ON "CompetitionPhase"("categoryId", "divisionId");

CREATE UNIQUE INDEX "CompetitionPhase_categoryId_name_null_division_key"
ON "CompetitionPhase"("categoryId", "name") WHERE "divisionId" IS NULL;
CREATE UNIQUE INDEX "CompetitionPhase_categoryId_divisionId_name_key"
ON "CompetitionPhase"("categoryId", "divisionId", "name") WHERE "divisionId" IS NOT NULL;
