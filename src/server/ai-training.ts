import { Prisma } from "@prisma/client";
import type { FewShotFlow } from "@/lib/ai/few-shot";
import { ragConfigFromEnv, upsertKnowledge } from "@/lib/ai/rag";
import { prisma } from "@/lib/db";

export type TrainingExampleInput = {
  workspaceId: string;
  clientId?: string | null;
  flow: FewShotFlow;
  intent: string;
  userMessage: string;
  systemContext?: string;
  rawAiOutput?: unknown;
  verifiedOutput: Record<string, unknown>;
  wasEdited?: boolean;
  verified?: boolean;
  source?: string;
};

export type TrainingExampleRow = {
  id: string;
  flow: string;
  intent: string;
  userMessage: string;
  systemContext: string;
  verifiedOutput: unknown;
  wasEdited: boolean;
  createdAt: Date;
};

export type TrainingDatasetStats = {
  total: number;
  verified: number;
  edited: number;
  byFlow: Record<string, number>;
};

const FLOW_SYSTEM_PROMPTS: Record<string, string> = {
  voucher: "You are Taxone, a WhatsApp accounting assistant for Indian small businesses. Extract structured voucher JSON from Hinglish/Hindi/English messages.",
  stock: "You are Taxone, a WhatsApp stock & inventory assistant for Indian shop owners. Extract structured stock item/movement JSON from Hinglish/Hindi/English messages.",
  money: "You are Taxone, a WhatsApp income & expense assistant for Indian shop owners. Extract structured income/expense JSON from Hinglish/Hindi/English messages.",
  report: "You are Taxone, a WhatsApp accounting report assistant. Identify the requested report intent and filters in structured JSON.",
  confirm: "You are Taxone, a WhatsApp assistant. Classify natural Hinglish confirmation, edit, or cancel replies into structured JSON.",
};

/**
 * Formats a verified AiTrainingExample row into a standard chat fine-tuning JSONL line.
 */
export function formatTrainingExampleJsonl(row: TrainingExampleRow): string {
  const baseSystem = FLOW_SYSTEM_PROMPTS[row.flow] ?? FLOW_SYSTEM_PROMPTS.voucher;
  const systemContent = row.systemContext ? baseSystem + "\n" + row.systemContext : baseSystem;
  return JSON.stringify({
    messages: [
      { role: "system", content: systemContent },
      { role: "user", content: row.userMessage },
      { role: "assistant", content: JSON.stringify(row.verifiedOutput) },
    ],
    metadata: {
      id: row.id,
      flow: row.flow,
      intent: row.intent,
      wasEdited: row.wasEdited,
      createdAt: row.createdAt.toISOString(),
    },
  });
}

/**
 * Logs a verified/corrected WhatsApp interaction for fine-tuning and optionally indexes it into Qdrant.
 * Fire-and-forget safe: never throws or interrupts the user's WhatsApp flow.
 */
export async function recordTrainingExample(input: TrainingExampleInput): Promise<void> {
  const cleanMessage = input.userMessage.trim();
  if (!cleanMessage) return;
  try {
    const created = await prisma.aiTrainingExample.create({
      data: {
        workspaceId: input.workspaceId,
        clientId: input.clientId ?? null,
        flow: input.flow,
        intent: input.intent.slice(0, 60),
        userMessage: cleanMessage.slice(0, 1500),
        systemContext: (input.systemContext ?? "").slice(0, 1500),
        rawAiOutput: input.rawAiOutput !== undefined ? (input.rawAiOutput as Prisma.InputJsonValue) : Prisma.JsonNull,
        verifiedOutput: input.verifiedOutput as Prisma.InputJsonValue,
        wasEdited: Boolean(input.wasEdited),
        verified: input.verified ?? true,
        source: input.source ?? "WHATSAPP",
      },
    });

    // Best-effort workspace-specific RAG indexing when Qdrant + Voyage AI are configured.
    const ragCfg = ragConfigFromEnv();
    if (ragCfg.enabled && (input.verified ?? true)) {
      const summary =
        "Verified " +
        input.flow +
        " example: " +
        JSON.stringify(cleanMessage.slice(0, 240)) +
        " => " +
        JSON.stringify(input.verifiedOutput).slice(0, 320);
      void upsertKnowledge(
        [{ id: "ex-" + created.id, category: "workspace_example", text: summary, workspaceId: input.workspaceId }],
        ragCfg,
      ).catch(() => {});
    }
  } catch (error) {
    console.warn("[ai-training] failed to record example:", error instanceof Error ? error.message : String(error));
  }
}

export async function getTrainingDatasetStats(workspaceId: string | null): Promise<TrainingDatasetStats> {
  const where = workspaceId ? { workspaceId } : {};
  const [total, verified, edited, grouped] = await Promise.all([
    prisma.aiTrainingExample.count({ where }),
    prisma.aiTrainingExample.count({ where: { ...where, verified: true } }),
    prisma.aiTrainingExample.count({ where: { ...where, verified: true, wasEdited: true } }),
    prisma.aiTrainingExample.groupBy({
      by: ["flow"],
      where: { ...where, verified: true },
      _count: { _all: true },
    }),
  ]);
  const byFlow: Record<string, number> = {};
  for (const row of grouped) {
    byFlow[row.flow] = row._count._all;
  }
  return { total, verified, edited, byFlow };
}

export async function exportTrainingDatasetJsonl(
  workspaceId: string | null,
  options: { flow?: string; onlyVerified?: boolean } = {},
): Promise<{ jsonl: string; count: number }> {
  const where: Prisma.AiTrainingExampleWhereInput = {
    ...(workspaceId ? { workspaceId } : {}),
    ...(options.flow ? { flow: options.flow } : {}),
    ...(options.onlyVerified !== false ? { verified: true } : {}),
  };
  const rows = await prisma.aiTrainingExample.findMany({
    where,
    orderBy: { createdAt: "asc" },
    take: 10000,
    select: {
      id: true,
      flow: true,
      intent: true,
      userMessage: true,
      systemContext: true,
      verifiedOutput: true,
      wasEdited: true,
      createdAt: true,
    },
  });
  const lines = rows.map((row) => formatTrainingExampleJsonl(row));
  return { jsonl: lines.join("\n") + (lines.length ? "\n" : ""), count: rows.length };
}
