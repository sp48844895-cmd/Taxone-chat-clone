-- Write intents and approvals (phase 2). Additive only.
-- CreateEnum
CREATE TYPE "IntentStatus" AS ENUM ('PENDING', 'APPROVED', 'CLAIMED', 'SUBMITTED', 'APPLIED', 'REJECTED', 'FAILED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "IntentTarget" AS ENUM ('BOOKS', 'TALLY');

-- CreateTable
CREATE TABLE "WriteIntent" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "status" "IntentStatus" NOT NULL DEFAULT 'PENDING',
    "target" "IntentTarget" NOT NULL DEFAULT 'BOOKS',
    "idempotencyKey" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "party" TEXT NOT NULL DEFAULT '',
    "amountPaise" BIGINT NOT NULL DEFAULT 0,
    "voucherDate" TEXT NOT NULL DEFAULT '',
    "payload" JSONB NOT NULL,
    "guards" JSONB NOT NULL,
    "intakeId" TEXT,
    "waMessageId" TEXT,
    "requestedByPhone" TEXT NOT NULL DEFAULT '',
    "requestedByUserId" TEXT,
    "requestedByName" TEXT NOT NULL DEFAULT '',
    "requestedByRole" TEXT NOT NULL DEFAULT '',
    "decidedByPhone" TEXT NOT NULL DEFAULT '',
    "decidedByUserId" TEXT,
    "decidedByName" TEXT NOT NULL DEFAULT '',
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT NOT NULL DEFAULT '',
    "voucherId" TEXT,
    "error" TEXT NOT NULL DEFAULT '',
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "membershipId" TEXT,

    CONSTRAINT "WriteIntent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntentEvent" (
    "id" TEXT NOT NULL,
    "intentId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "actor" TEXT NOT NULL DEFAULT '',
    "detail" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntentEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApprovalPolicy" (
    "clientId" TEXT NOT NULL,
    "staffLimitPaise" BIGINT NOT NULL DEFAULT 5000000,
    "duplicateGuard" BOOLEAN NOT NULL DEFAULT true,
    "duplicateWindowDays" INTEGER NOT NULL DEFAULT 3,
    "expensePartyGuard" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApprovalPolicy_pkey" PRIMARY KEY ("clientId")
);

-- CreateIndex
CREATE UNIQUE INDEX "WriteIntent_seq_key" ON "WriteIntent"("seq");

-- CreateIndex
CREATE INDEX "WriteIntent_workspaceId_status_createdAt_idx" ON "WriteIntent"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "WriteIntent_clientId_status_idx" ON "WriteIntent"("clientId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "WriteIntent_workspaceId_idempotencyKey_key" ON "WriteIntent"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "IntentEvent_intentId_createdAt_idx" ON "IntentEvent"("intentId", "createdAt");

-- AddForeignKey
ALTER TABLE "WriteIntent" ADD CONSTRAINT "WriteIntent_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WriteIntent" ADD CONSTRAINT "WriteIntent_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WriteIntent" ADD CONSTRAINT "WriteIntent_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "Membership"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntentEvent" ADD CONSTRAINT "IntentEvent_intentId_fkey" FOREIGN KEY ("intentId") REFERENCES "WriteIntent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApprovalPolicy" ADD CONSTRAINT "ApprovalPolicy_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

