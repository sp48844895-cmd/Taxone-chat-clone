-- Phase 4: Role-Based WhatsApp Access (Owner / Accountant / Staff)
DO $$ BEGIN
  CREATE TYPE "WhatsAppRole" AS ENUM ('OWNER', 'ACCOUNTANT', 'STAFF');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "WhatsAppMember" (
  "id" TEXT NOT NULL,
  "workspaceId" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "name" TEXT NOT NULL DEFAULT '',
  "role" "WhatsAppRole" NOT NULL DEFAULT 'STAFF',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "WhatsAppMember_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "WhatsAppMember_workspaceId_phone_key" ON "WhatsAppMember"("workspaceId", "phone");
CREATE INDEX IF NOT EXISTS "WhatsAppMember_workspaceId_idx" ON "WhatsAppMember"("workspaceId");

DO $$ BEGIN
  ALTER TABLE "WhatsAppMember" ADD CONSTRAINT "WhatsAppMember_workspaceId_fkey"
    FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
