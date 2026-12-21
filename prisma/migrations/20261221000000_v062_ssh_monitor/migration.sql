-- v0.6.2: 「SSH 登录」 server monitors (password / private key, pinned host key)
ALTER TABLE "Monitor" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'agent';
ALTER TABLE "Monitor" ADD COLUMN "sshAuth" TEXT NOT NULL DEFAULT 'password';
ALTER TABLE "Monitor" ADD COLUMN "sshPassword" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Monitor" ADD COLUMN "sshKey" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Monitor" ADD COLUMN "sshPassphrase" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Monitor" ADD COLUMN "sshHostKey" TEXT NOT NULL DEFAULT '';
