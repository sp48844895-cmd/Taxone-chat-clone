-- CreateTable: AiTrainingExample for verified WhatsApp fine-tuning dataset
CREATE TABLE IF NOT EXISTS "AiTrainingExample" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT,
    "flow" TEXT NOT NULL,
    "intent" TEXT NOT NULL DEFAULT '',
    "userMessage" TEXT NOT NULL,
    "systemContext" TEXT NOT NULL DEFAULT '',
    "rawAiOutput" JSONB,
    "verifiedOutput" JSONB NOT NULL,
    "wasEdited" BOOLEAN NOT NULL DEFAULT false,
    "verified" BOOLEAN NOT NULL DEFAULT true,
    "source" TEXT NOT NULL DEFAULT 'WHATSAPP',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiTrainingExample_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AiTrainingExample_workspaceId_verified_createdAt_idx" ON "AiTrainingExample"("workspaceId", "verified", "createdAt");
CREATE INDEX IF NOT EXISTS "AiTrainingExample_flow_verified_idx" ON "AiTrainingExample"("flow", "verified");
