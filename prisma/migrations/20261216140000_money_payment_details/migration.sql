-- AlterTable
ALTER TABLE "MoneyEntry" ADD COLUMN     "bankName" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "bankType" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "reference" TEXT NOT NULL DEFAULT '';

