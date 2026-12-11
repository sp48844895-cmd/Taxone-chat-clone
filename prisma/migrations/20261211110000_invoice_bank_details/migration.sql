-- Bank and UPI details printed on the GST tax invoice, plus optional due date and ship-to per voucher.
ALTER TABLE "Workspace" ADD COLUMN "bankName" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Workspace" ADD COLUMN "bankAccount" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Workspace" ADD COLUMN "bankIfsc" TEXT NOT NULL DEFAULT '';
ALTER TABLE "Workspace" ADD COLUMN "upiId" TEXT NOT NULL DEFAULT '';
ALTER TABLE "VoucherDraft" ADD COLUMN "dueDate" TEXT NOT NULL DEFAULT '';
ALTER TABLE "VoucherDraft" ADD COLUMN "shipTo" TEXT NOT NULL DEFAULT '';
