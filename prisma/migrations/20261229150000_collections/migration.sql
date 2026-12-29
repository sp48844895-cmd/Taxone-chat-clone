-- Collections and payment reminders (phase 7). Additive only.
-- CreateEnum
CREATE TYPE "ReminderBatchStatus" AS ENUM ('PENDING', 'SENT', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ReminderStatus" AS ENUM ('DRAFT', 'SENT', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "Party" ADD COLUMN     "reminderOptOutAt" TIMESTAMP(3),
ADD COLUMN     "remindersAllowed" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "CollectionPolicy" (
    "clientId" TEXT NOT NULL,
    "minDaysOverdue" INTEGER NOT NULL DEFAULT 7,
    "minAmountPaise" BIGINT NOT NULL DEFAULT 10000,
    "cooldownDays" INTEGER NOT NULL DEFAULT 7,
    "templateName" TEXT NOT NULL DEFAULT 'payment_reminder',
    "templateLanguage" TEXT NOT NULL DEFAULT 'en',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CollectionPolicy_pkey" PRIMARY KEY ("clientId")
);

-- CreateTable
CREATE TABLE "ReminderBatch" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "status" "ReminderBatchStatus" NOT NULL DEFAULT 'PENDING',
    "createdBy" TEXT NOT NULL DEFAULT '',
    "decidedBy" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "ReminderBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Reminder" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "partyId" TEXT NOT NULL,
    "partyName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "amountPaise" BIGINT NOT NULL,
    "oldestBillDate" TEXT NOT NULL,
    "daysOverdue" INTEGER NOT NULL,
    "bills" JSONB NOT NULL,
    "status" "ReminderStatus" NOT NULL DEFAULT 'DRAFT',
    "skipReason" TEXT NOT NULL DEFAULT '',
    "waMessageId" TEXT,
    "error" TEXT NOT NULL DEFAULT '',
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Reminder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ReminderBatch_seq_key" ON "ReminderBatch"("seq");

-- CreateIndex
CREATE INDEX "ReminderBatch_clientId_status_idx" ON "ReminderBatch"("clientId", "status");

-- CreateIndex
CREATE INDEX "Reminder_batchId_idx" ON "Reminder"("batchId");

-- CreateIndex
CREATE INDEX "Reminder_partyId_sentAt_idx" ON "Reminder"("partyId", "sentAt");

-- CreateIndex
CREATE INDEX "Reminder_phone_idx" ON "Reminder"("phone");

-- AddForeignKey
ALTER TABLE "CollectionPolicy" ADD CONSTRAINT "CollectionPolicy_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReminderBatch" ADD CONSTRAINT "ReminderBatch_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "ReminderBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Reminder" ADD CONSTRAINT "Reminder_partyId_fkey" FOREIGN KEY ("partyId") REFERENCES "Party"("id") ON DELETE CASCADE ON UPDATE CASCADE;

