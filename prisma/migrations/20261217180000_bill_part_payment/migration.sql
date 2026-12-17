-- AlterTable
ALTER TABLE "VoucherDraft" ADD COLUMN "billId" TEXT;

-- CreateIndex
CREATE INDEX "VoucherDraft_billId_idx" ON "VoucherDraft"("billId");
