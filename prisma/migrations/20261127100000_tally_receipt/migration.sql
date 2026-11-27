-- CreateEnum
CREATE TYPE "SummaryLanguage" AS ENUM ('HINGLISH', 'ENGLISH');

-- AlterTable
ALTER TABLE "Client" ADD COLUMN "summaryLanguage" "SummaryLanguage" NOT NULL DEFAULT 'HINGLISH';

-- CreateTable
CREATE TABLE "OutboundFile" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "mime" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,

    CONSTRAINT "OutboundFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PostingNotice" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "voucherKey" TEXT NOT NULL DEFAULT '',
    "messageId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PostingNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "OutboundFile_messageId_key" ON "OutboundFile"("messageId");

-- CreateIndex
CREATE UNIQUE INDEX "PostingNotice_jobId_voucherKey_key" ON "PostingNotice"("jobId", "voucherKey");

-- AddForeignKey
ALTER TABLE "OutboundFile" ADD CONSTRAINT "OutboundFile_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;
