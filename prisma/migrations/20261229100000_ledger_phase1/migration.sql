-- Ledger tables (phase 1). Additive only: creates new tables, changes no existing data.
-- CreateEnum
CREATE TYPE "AccountNature" AS ENUM ('ASSET', 'LIABILITY', 'INCOME', 'EXPENSE');

-- CreateEnum
CREATE TYPE "EntrySide" AS ENUM ('DR', 'CR');

-- CreateTable
CREATE TABLE "AccountGroup" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "parentId" TEXT,
    "nature" "AccountNature" NOT NULL,
    "isSystem" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "partyId" TEXT,
    "openingPaise" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EntryLine" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "voucherId" TEXT,
    "moneyEntryId" TEXT,
    "accountId" TEXT NOT NULL,
    "side" "EntrySide" NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "entryDate" TEXT NOT NULL,
    "lineNo" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EntryLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinancialYear" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "startDate" TEXT NOT NULL,
    "endDate" TEXT NOT NULL,
    "lockedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinancialYear_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VoucherSeries" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "kind" "VoucherKind" NOT NULL,
    "fyLabel" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "nextNumber" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VoucherSeries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BillAllocation" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "billId" TEXT NOT NULL,
    "settlementId" TEXT NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BillAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccountGroup_clientId_nameKey_key" ON "AccountGroup"("clientId", "nameKey");

-- CreateIndex
CREATE INDEX "Account_groupId_idx" ON "Account"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_clientId_nameKey_key" ON "Account"("clientId", "nameKey");

-- CreateIndex
CREATE INDEX "EntryLine_clientId_accountId_entryDate_idx" ON "EntryLine"("clientId", "accountId", "entryDate");

-- CreateIndex
CREATE INDEX "EntryLine_clientId_entryDate_idx" ON "EntryLine"("clientId", "entryDate");

-- CreateIndex
CREATE INDEX "EntryLine_voucherId_idx" ON "EntryLine"("voucherId");

-- CreateIndex
CREATE INDEX "EntryLine_moneyEntryId_idx" ON "EntryLine"("moneyEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "FinancialYear_clientId_label_key" ON "FinancialYear"("clientId", "label");

-- CreateIndex
CREATE UNIQUE INDEX "VoucherSeries_clientId_kind_fyLabel_key" ON "VoucherSeries"("clientId", "kind", "fyLabel");

-- CreateIndex
CREATE INDEX "BillAllocation_clientId_idx" ON "BillAllocation"("clientId");

-- CreateIndex
CREATE INDEX "BillAllocation_settlementId_idx" ON "BillAllocation"("settlementId");

-- CreateIndex
CREATE UNIQUE INDEX "BillAllocation_billId_settlementId_key" ON "BillAllocation"("billId", "settlementId");

-- AddForeignKey
ALTER TABLE "AccountGroup" ADD CONSTRAINT "AccountGroup_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccountGroup" ADD CONSTRAINT "AccountGroup_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "AccountGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "AccountGroup"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EntryLine" ADD CONSTRAINT "EntryLine_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EntryLine" ADD CONSTRAINT "EntryLine_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "VoucherDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EntryLine" ADD CONSTRAINT "EntryLine_moneyEntryId_fkey" FOREIGN KEY ("moneyEntryId") REFERENCES "MoneyEntry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EntryLine" ADD CONSTRAINT "EntryLine_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FinancialYear" ADD CONSTRAINT "FinancialYear_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherSeries" ADD CONSTRAINT "VoucherSeries_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillAllocation" ADD CONSTRAINT "BillAllocation_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillAllocation" ADD CONSTRAINT "BillAllocation_billId_fkey" FOREIGN KEY ("billId") REFERENCES "VoucherDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BillAllocation" ADD CONSTRAINT "BillAllocation_settlementId_fkey" FOREIGN KEY ("settlementId") REFERENCES "VoucherDraft"("id") ON DELETE CASCADE ON UPDATE CASCADE;

