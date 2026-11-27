-- CreateEnum
CREATE TYPE "TallyPosting" AS ENUM ('AUTO', 'REVIEW');

-- AlterEnum
ALTER TYPE "TallyJobType" ADD VALUE 'UNDO';

-- AlterTable
ALTER TABLE "BankTransaction" ADD COLUMN     "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "dedupeKey" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "tallyConfidence" DOUBLE PRECISION NOT NULL DEFAULT 0.8,
ADD COLUMN     "tallyMode" "TallyPosting" NOT NULL DEFAULT 'AUTO';

-- AlterTable
ALTER TABLE "RegisterRow" ADD COLUMN     "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0,
ADD COLUMN     "dedupeKey" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "quantity" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "unit" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "VoucherDraft" ADD COLUMN     "dedupeKey" TEXT;

-- CreateTable
CREATE TABLE "TallyAudit" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT,
    "jobId" TEXT,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL DEFAULT '',
    "undo" JSONB NOT NULL,
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TallyAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TallyAudit_workspaceId_createdAt_idx" ON "TallyAudit"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "VoucherDraft_workspaceId_dedupeKey_key" ON "VoucherDraft"("workspaceId", "dedupeKey");

-- AddForeignKey
ALTER TABLE "TallyAudit" ADD CONSTRAINT "TallyAudit_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
