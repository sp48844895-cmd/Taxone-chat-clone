-- CreateEnum
CREATE TYPE "StatementSource" AS ENUM ('WHATSAPP', 'UPLOAD');

-- CreateEnum
CREATE TYPE "SuggestionSource" AS ENUM ('LEARNED', 'MOCK_AI');

-- CreateEnum
CREATE TYPE "StatementTxnStatus" AS ENUM ('PENDING', 'PUSHED', 'FAILED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "VoucherKind" ADD VALUE 'PAYMENT';
ALTER TYPE "VoucherKind" ADD VALUE 'RECEIPT';
ALTER TYPE "VoucherKind" ADD VALUE 'CONTRA';

-- CreateTable
CREATE TABLE "BankStatement" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "messageId" TEXT,
    "source" "StatementSource" NOT NULL,
    "filename" TEXT NOT NULL,
    "bank" TEXT NOT NULL,
    "scanned" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BankStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BankTransaction" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "statementId" TEXT NOT NULL,
    "postedOn" TEXT NOT NULL,
    "narration" TEXT NOT NULL,
    "debit" TEXT NOT NULL DEFAULT '',
    "credit" TEXT NOT NULL DEFAULT '',
    "balance" TEXT NOT NULL DEFAULT '',
    "suggestedLedger" TEXT NOT NULL,
    "suggestionSource" "SuggestionSource" NOT NULL,
    "suggestionNote" TEXT NOT NULL DEFAULT '',
    "ledger" TEXT NOT NULL,
    "voucherKind" "VoucherKind" NOT NULL,
    "status" "StatementTxnStatus" NOT NULL DEFAULT 'PENDING',
    "voucherDraftId" TEXT,
    "error" TEXT,

    CONSTRAINT "BankTransaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LedgerMemory" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "ledger" TEXT NOT NULL,
    "uses" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "LedgerMemory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BankStatement_clientId_createdAt_idx" ON "BankStatement"("clientId", "createdAt");

-- CreateIndex
CREATE INDEX "BankTransaction_statementId_idx" ON "BankTransaction"("statementId");

-- CreateIndex
CREATE UNIQUE INDEX "LedgerMemory_clientId_token_key" ON "LedgerMemory"("clientId", "token");

-- AddForeignKey
ALTER TABLE "BankStatement" ADD CONSTRAINT "BankStatement_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankStatement" ADD CONSTRAINT "BankStatement_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankTransaction" ADD CONSTRAINT "BankTransaction_statementId_fkey" FOREIGN KEY ("statementId") REFERENCES "BankStatement"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankTransaction" ADD CONSTRAINT "BankTransaction_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BankTransaction" ADD CONSTRAINT "BankTransaction_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerMemory" ADD CONSTRAINT "LedgerMemory_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LedgerMemory" ADD CONSTRAINT "LedgerMemory_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
