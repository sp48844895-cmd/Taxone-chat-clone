-- Marks whether a voucher's entry lines are current. Additive only.
ALTER TABLE "VoucherDraft" ADD COLUMN "ledgerSyncedAt" TIMESTAMP(3),
ADD COLUMN "ledgerIssue" TEXT NOT NULL DEFAULT '';

ALTER TABLE "MoneyEntry" ADD COLUMN "ledgerSyncedAt" TIMESTAMP(3),
ADD COLUMN "ledgerIssue" TEXT NOT NULL DEFAULT '';
