-- Order of a team inside its pool (null: alphabetical, as before).
ALTER TABLE "Team" ADD COLUMN "groupPosition" INTEGER;
