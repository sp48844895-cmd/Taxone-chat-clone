-- CreateEnum
CREATE TYPE "RegisterKind" AS ENUM ('SALES', 'PURCHASE', 'PARTY');

-- CreateEnum
CREATE TYPE "RegisterSource" AS ENUM ('WHATSAPP', 'UPLOAD');

-- CreateEnum
CREATE TYPE "RegisterStatus" AS ENUM ('READY', 'NEEDS_FILE');

-- CreateTable
CREATE TABLE "ColumnMap" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "mappings" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ColumnMap_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RegisterImport" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "messageId" TEXT,
    "source" "RegisterSource" NOT NULL,
    "status" "RegisterStatus" NOT NULL DEFAULT 'READY',
    "filename" TEXT NOT NULL,
    "sheetName" TEXT NOT NULL DEFAULT '',
    "headerRow" INTEGER NOT NULL DEFAULT 0,
    "kind" "RegisterKind" NOT NULL DEFAULT 'SALES',
    "fingerprint" TEXT NOT NULL DEFAULT '',
    "mappings" JSONB NOT NULL,
    "sources" JSONB NOT NULL,
    "rawHeaders" JSONB NOT NULL,
    "rawRows" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RegisterImport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RegisterRow" (
    "id" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "invoiceNo" TEXT NOT NULL DEFAULT '',
    "invoiceDate" TEXT NOT NULL DEFAULT '',
    "party" TEXT NOT NULL DEFAULT '',
    "gstin" TEXT NOT NULL DEFAULT '',
    "taxable" TEXT NOT NULL DEFAULT '',
    "cgst" TEXT NOT NULL DEFAULT '',
    "sgst" TEXT NOT NULL DEFAULT '',
    "igst" TEXT NOT NULL DEFAULT '',
    "total" TEXT NOT NULL DEFAULT '',
    "hsn" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "voucherDraftId" TEXT,
    "error" TEXT,

    CONSTRAINT "RegisterRow_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ColumnMap_clientId_fingerprint_key" ON "ColumnMap"("clientId", "fingerprint");

-- CreateIndex
CREATE INDEX "RegisterImport_clientId_createdAt_idx" ON "RegisterImport"("clientId", "createdAt");

-- CreateIndex
CREATE INDEX "RegisterRow_importId_idx" ON "RegisterRow"("importId");

-- AddForeignKey
ALTER TABLE "ColumnMap" ADD CONSTRAINT "ColumnMap_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ColumnMap" ADD CONSTRAINT "ColumnMap_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RegisterImport" ADD CONSTRAINT "RegisterImport_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RegisterImport" ADD CONSTRAINT "RegisterImport_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RegisterRow" ADD CONSTRAINT "RegisterRow_importId_fkey" FOREIGN KEY ("importId") REFERENCES "RegisterImport"("id") ON DELETE CASCADE ON UPDATE CASCADE;
