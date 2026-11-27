-- CreateEnum
CREATE TYPE "TallyJobType" AS ENUM ('LIST_COMPANIES', 'FETCH_LEDGERS', 'PUSH_VOUCHERS');

-- CreateEnum
CREATE TYPE "TallyJobStatus" AS ENUM ('QUEUED', 'CLAIMED', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "VoucherKind" AS ENUM ('SALES', 'PURCHASE');

-- CreateEnum
CREATE TYPE "VoucherStatus" AS ENUM ('DRAFT', 'QUEUED', 'PUSHED', 'FAILED');

-- CreateTable
CREATE TABLE "ClientAssignment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnregisteredAttempt" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "waMessageId" TEXT NOT NULL,
    "replyStatus" TEXT NOT NULL,
    "replyError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UnregisteredAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConnectorToken" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "lastSeenAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConnectorToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TallyJob" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT,
    "type" "TallyJobType" NOT NULL,
    "status" "TallyJobStatus" NOT NULL DEFAULT 'QUEUED',
    "payload" JSONB NOT NULL,
    "result" JSONB,
    "error" TEXT,
    "claimedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TallyJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TallyCompany" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,

    CONSTRAINT "TallyCompany_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TallyLedger" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parent" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "TallyLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TallyLink" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "companyName" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TallyLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VoucherDraft" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "kind" "VoucherKind" NOT NULL,
    "voucherDate" TEXT NOT NULL,
    "voucherNumber" TEXT NOT NULL,
    "partyLedger" TEXT NOT NULL,
    "accountLedger" TEXT NOT NULL,
    "amount" TEXT NOT NULL,
    "narration" TEXT NOT NULL DEFAULT '',
    "status" "VoucherStatus" NOT NULL DEFAULT 'DRAFT',
    "tallyVoucherId" TEXT,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VoucherDraft_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ClientAssignment_userId_workspaceId_idx" ON "ClientAssignment"("userId", "workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientAssignment_clientId_userId_key" ON "ClientAssignment"("clientId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "UnregisteredAttempt_waMessageId_key" ON "UnregisteredAttempt"("waMessageId");

-- CreateIndex
CREATE INDEX "UnregisteredAttempt_workspaceId_createdAt_idx" ON "UnregisteredAttempt"("workspaceId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ConnectorToken_tokenHash_key" ON "ConnectorToken"("tokenHash");

-- CreateIndex
CREATE INDEX "ConnectorToken_workspaceId_idx" ON "ConnectorToken"("workspaceId");

-- CreateIndex
CREATE INDEX "TallyJob_workspaceId_status_createdAt_idx" ON "TallyJob"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TallyCompany_workspaceId_name_key" ON "TallyCompany"("workspaceId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "TallyLedger_workspaceId_companyName_name_key" ON "TallyLedger"("workspaceId", "companyName", "name");

-- CreateIndex
CREATE UNIQUE INDEX "TallyLink_clientId_key" ON "TallyLink"("clientId");

-- CreateIndex
CREATE INDEX "VoucherDraft_clientId_createdAt_idx" ON "VoucherDraft"("clientId", "createdAt");

-- AddForeignKey
ALTER TABLE "ClientAssignment" ADD CONSTRAINT "ClientAssignment_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientAssignment" ADD CONSTRAINT "ClientAssignment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientAssignment" ADD CONSTRAINT "ClientAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnregisteredAttempt" ADD CONSTRAINT "UnregisteredAttempt_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConnectorToken" ADD CONSTRAINT "ConnectorToken_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyJob" ADD CONSTRAINT "TallyJob_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyCompany" ADD CONSTRAINT "TallyCompany_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyLedger" ADD CONSTRAINT "TallyLedger_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyLink" ADD CONSTRAINT "TallyLink_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyLink" ADD CONSTRAINT "TallyLink_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherDraft" ADD CONSTRAINT "VoucherDraft_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VoucherDraft" ADD CONSTRAINT "VoucherDraft_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
