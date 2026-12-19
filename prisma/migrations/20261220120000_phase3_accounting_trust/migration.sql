-- Phase 3: Accounting trust, wamid dedupe, party defaults, misparse log, kill switch, period lock, reversal link

ALTER TABLE "Workspace"
  ADD COLUMN IF NOT EXISTS "writesPaused" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "periodLockedBefore" TEXT NOT NULL DEFAULT '';

ALTER TABLE "VoucherDraft"
  ADD COLUMN IF NOT EXISTS "reversesId" TEXT;

CREATE INDEX IF NOT EXISTS "VoucherDraft_reversesId_idx" ON "VoucherDraft"("reversesId");

CREATE TABLE IF NOT EXISTS "ProcessedWhatsAppMessage" (
  "id" TEXT NOT NULL,
  "wamid" TEXT NOT NULL,
  "workspaceId" TEXT,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProcessedWhatsAppMessage_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ProcessedWhatsAppMessage_wamid_key" ON "ProcessedWhatsAppMessage"("wamid");
CREATE INDEX IF NOT EXISTS "ProcessedWhatsAppMessage_workspaceId_receivedAt_idx" ON "ProcessedWhatsAppMessage"("workspaceId", "receivedAt");

ALTER TABLE "ProcessedWhatsAppMessage"
  DROP CONSTRAINT IF EXISTS "ProcessedWhatsAppMessage_workspaceId_fkey";
ALTER TABLE "ProcessedWhatsAppMessage"
  ADD CONSTRAINT "ProcessedWhatsAppMessage_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "PartyDefault" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "clientId" TEXT NOT NULL,
  "partyKey" TEXT NOT NULL,
  "partyName" TEXT NOT NULL,
  "defaultMode" TEXT NOT NULL DEFAULT '',
  "defaultBank" TEXT NOT NULL DEFAULT '',
  "lastItemRates" JSONB,
  "uses" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PartyDefault_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PartyDefault_clientId_partyKey_key" ON "PartyDefault"("clientId", "partyKey");
CREATE INDEX IF NOT EXISTS "PartyDefault_workspaceId_clientId_idx" ON "PartyDefault"("workspaceId", "clientId");

ALTER TABLE "PartyDefault"
  DROP CONSTRAINT IF EXISTS "PartyDefault_workspaceId_fkey";
ALTER TABLE "PartyDefault"
  ADD CONSTRAINT "PartyDefault_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PartyDefault"
  DROP CONSTRAINT IF EXISTS "PartyDefault_clientId_fkey";
ALTER TABLE "PartyDefault"
  ADD CONSTRAINT "PartyDefault_clientId_fkey"
  FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "MisparseLog" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "clientId" TEXT,
  "rawMessage" TEXT NOT NULL,
  "parsedIntent" TEXT NOT NULL DEFAULT '',
  "parsedDraft" JSONB,
  "correctionReason" TEXT NOT NULL DEFAULT '',
  "correctionText" TEXT NOT NULL DEFAULT '',
  "waMessageId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MisparseLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "MisparseLog_workspaceId_createdAt_idx" ON "MisparseLog"("workspaceId", "createdAt");
CREATE INDEX IF NOT EXISTS "MisparseLog_clientId_createdAt_idx" ON "MisparseLog"("clientId", "createdAt");

ALTER TABLE "MisparseLog"
  DROP CONSTRAINT IF EXISTS "MisparseLog_workspaceId_fkey";
ALTER TABLE "MisparseLog"
  ADD CONSTRAINT "MisparseLog_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

