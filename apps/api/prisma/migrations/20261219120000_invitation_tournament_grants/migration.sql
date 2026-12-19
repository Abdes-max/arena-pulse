-- Tournaments and permissions granted to a collaborator when they accept the invitation.
ALTER TABLE "Invitation" ADD COLUMN "tournamentGrants" JSONB;
