-- v0.6.3: remember whether an SSH monitor is Linux or Windows (skips detection on the next poll)
ALTER TABLE "Monitor" ADD COLUMN "sshOs" TEXT NOT NULL DEFAULT '';
