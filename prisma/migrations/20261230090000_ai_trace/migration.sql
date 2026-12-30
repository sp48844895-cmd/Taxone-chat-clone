-- AI request traces. Additive only.
-- CreateTable
CREATE TABLE "AiTrace" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT,
    "clientId" TEXT,
    "turnId" TEXT,
    "kind" TEXT NOT NULL,
    "feature" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL DEFAULT '',
    "request" JSONB NOT NULL,
    "response" JSONB,
    "inputPreview" TEXT NOT NULL DEFAULT '',
    "outputPreview" TEXT NOT NULL DEFAULT '',
    "stopReason" TEXT,
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "status" INTEGER,
    "error" TEXT,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiTrace_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiTrace_workspaceId_createdAt_idx" ON "AiTrace"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "AiTrace_clientId_createdAt_idx" ON "AiTrace"("clientId", "createdAt");

-- CreateIndex
CREATE INDEX "AiTrace_turnId_idx" ON "AiTrace"("turnId");

-- CreateIndex
CREATE INDEX "AiTrace_createdAt_idx" ON "AiTrace"("createdAt");
