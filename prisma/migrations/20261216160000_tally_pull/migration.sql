-- AlterEnum
ALTER TYPE "TallyJobType" ADD VALUE 'PULL_BOOKS';

-- AlterTable
ALTER TABLE "TallyLedger" ADD COLUMN     "address" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "alterId" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "closingBalance" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "email" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "gstin" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "guid" TEXT,
ADD COLUMN     "openingBalance" DECIMAL(18,2) NOT NULL DEFAULT 0,
ADD COLUMN     "phone" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "pincode" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "primaryGroup" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "pullJobId" TEXT,
ADD COLUMN     "state" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "syncedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "TallySync" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "companyInfo" JSONB NOT NULL DEFAULT '{}',
    "booksFrom" TEXT NOT NULL DEFAULT '',
    "balanceDate" TEXT NOT NULL DEFAULT '',
    "lastAlterId" INTEGER NOT NULL DEFAULT 0,
    "counts" JSONB NOT NULL DEFAULT '{}',
    "lastPullAt" TIMESTAMP(3),
    "lastFullAt" TIMESTAMP(3),
    "lastAttemptAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TallySync_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TallyGroup" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "guid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parent" TEXT NOT NULL DEFAULT '',
    "primaryGroup" TEXT NOT NULL DEFAULT '',
    "isRevenue" BOOLEAN NOT NULL DEFAULT false,
    "pullJobId" TEXT,

    CONSTRAINT "TallyGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TallyStockItem" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "guid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parent" TEXT NOT NULL DEFAULT '',
    "unit" TEXT NOT NULL DEFAULT '',
    "hsn" TEXT NOT NULL DEFAULT '',
    "openingQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "openingValue" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "closingQty" DECIMAL(18,3) NOT NULL DEFAULT 0,
    "closingRate" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "closingValue" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "alterId" INTEGER NOT NULL DEFAULT 0,
    "pullJobId" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TallyStockItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TallyVoucher" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "guid" TEXT NOT NULL,
    "masterId" TEXT NOT NULL DEFAULT '',
    "alterId" INTEGER NOT NULL DEFAULT 0,
    "date" TEXT NOT NULL,
    "voucherType" TEXT NOT NULL,
    "baseType" TEXT NOT NULL DEFAULT '',
    "number" TEXT NOT NULL DEFAULT '',
    "party" TEXT NOT NULL DEFAULT '',
    "narration" TEXT NOT NULL DEFAULT '',
    "amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "cancelled" BOOLEAN NOT NULL DEFAULT false,
    "optional" BOOLEAN NOT NULL DEFAULT false,
    "ledgerEntries" JSONB NOT NULL DEFAULT '[]',
    "inventoryEntries" JSONB NOT NULL DEFAULT '[]',
    "origin" TEXT NOT NULL DEFAULT 'TALLY',
    "voucherDraftId" TEXT,
    "pullJobId" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TallyVoucher_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TallySync_workspaceId_companyName_key" ON "TallySync"("workspaceId", "companyName");

-- CreateIndex
CREATE UNIQUE INDEX "TallyGroup_workspaceId_companyName_guid_key" ON "TallyGroup"("workspaceId", "companyName", "guid");

-- CreateIndex
CREATE UNIQUE INDEX "TallyStockItem_workspaceId_companyName_guid_key" ON "TallyStockItem"("workspaceId", "companyName", "guid");

-- CreateIndex
CREATE INDEX "TallyVoucher_workspaceId_companyName_date_idx" ON "TallyVoucher"("workspaceId", "companyName", "date");

-- CreateIndex
CREATE INDEX "TallyVoucher_workspaceId_companyName_party_idx" ON "TallyVoucher"("workspaceId", "companyName", "party");

-- CreateIndex
CREATE UNIQUE INDEX "TallyVoucher_workspaceId_companyName_guid_key" ON "TallyVoucher"("workspaceId", "companyName", "guid");

-- CreateIndex
CREATE UNIQUE INDEX "TallyLedger_workspaceId_companyName_guid_key" ON "TallyLedger"("workspaceId", "companyName", "guid");

-- AddForeignKey
ALTER TABLE "TallySync" ADD CONSTRAINT "TallySync_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyGroup" ADD CONSTRAINT "TallyGroup_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyStockItem" ADD CONSTRAINT "TallyStockItem_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyVoucher" ADD CONSTRAINT "TallyVoucher_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

