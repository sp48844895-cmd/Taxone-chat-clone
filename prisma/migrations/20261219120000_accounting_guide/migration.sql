-- Additive migration for Taxone Books accounting guide features (NO Tally)
ALTER TYPE "VoucherKind" ADD VALUE IF NOT EXISTS 'CREDIT_NOTE';
ALTER TYPE "VoucherKind" ADD VALUE IF NOT EXISTS 'DEBIT_NOTE';
ALTER TYPE "VoucherKind" ADD VALUE IF NOT EXISTS 'JOURNAL';

ALTER TYPE "VoucherStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';

ALTER TABLE "Workspace" ADD COLUMN IF NOT EXISTS "businessState" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Client" ADD COLUMN IF NOT EXISTS "businessState" TEXT NOT NULL DEFAULT '';

ALTER TABLE "VoucherDraft" ADD COLUMN IF NOT EXISTS "reference" TEXT NOT NULL DEFAULT '';
ALTER TABLE "VoucherDraft" ADD COLUMN IF NOT EXISTS "waMessageId" TEXT;
ALTER TABLE "VoucherDraft" ADD COLUMN IF NOT EXISTS "ledgerEntries" JSONB;

CREATE TABLE IF NOT EXISTS "AccountingAuditLog" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "voucherId" TEXT,
    "voucherNumber" TEXT NOT NULL DEFAULT '',
    "waMessageId" TEXT,
    "rawMessage" TEXT NOT NULL DEFAULT '',
    "payload" JSONB,
    "result" TEXT NOT NULL DEFAULT 'OK',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountingAuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AccountingAuditLog_workspaceId_createdAt_idx" ON "AccountingAuditLog"("workspaceId", "createdAt");
CREATE INDEX IF NOT EXISTS "AccountingAuditLog_clientId_createdAt_idx" ON "AccountingAuditLog"("clientId", "createdAt");
CREATE INDEX IF NOT EXISTS "AccountingAuditLog_voucherId_idx" ON "AccountingAuditLog"("voucherId");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'AccountingAuditLog_workspaceId_fkey'
  ) THEN
    ALTER TABLE "AccountingAuditLog"
      ADD CONSTRAINT "AccountingAuditLog_workspaceId_fkey"
      FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
