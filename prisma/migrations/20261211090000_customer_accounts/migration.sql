-- Customer accounts: each approved WhatsApp number gets its own workspace.
ALTER TABLE "Workspace" ADD COLUMN "customerPhone" TEXT;
ALTER TABLE "Workspace" ADD COLUMN "disabledAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "Workspace_customerPhone_key" ON "Workspace"("customerPhone");

ALTER TABLE "PhoneApproval" ADD COLUMN "profileName" TEXT NOT NULL DEFAULT '';

ALTER TABLE "HeldMessage" ADD COLUMN "profileName" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HeldMessage" ADD COLUMN "replayedAt" TIMESTAMP(3);
CREATE INDEX "HeldMessage_phone_createdAt_idx" ON "HeldMessage"("phone", "createdAt");
