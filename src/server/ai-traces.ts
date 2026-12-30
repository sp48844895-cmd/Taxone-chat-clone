import "server-only";

import type { Prisma } from "@prisma/client";

import { aiTraceEnabled } from "@/lib/ai-usage/record";
import { prisma } from "@/lib/db";
import { aiTraceDays } from "@/server/ai-usage-store";

export type AiTraceFilter = {
  /** Text to find in what was asked or what came back. */
  q?: string;
  feature?: string;
  failedOnly?: boolean;
  /** Return traces older than this id (paging). */
  before?: string;
  limit?: number;
};

const IST_OFFSET_MS = 330 * 60_000;

function istStamp(at: Date): string {
  return new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 19).replace("T", " ");
}

async function clientNames(ids: string[]): Promise<Map<string, { name: string; phone: string; workspace: string }>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const rows = await prisma.client.findMany({ where: { id: { in: unique } }, select: { id: true, name: true, phone: true, workspace: { select: { name: true } } } });
  return new Map(rows.map((row) => [row.id, { name: row.name, phone: row.phone, workspace: row.workspace?.name ?? "" }]));
}

/**
 * Recent AI calls, newest first. workspaceId null means every workspace
 * (platform admin only); otherwise only that workspace's calls.
 */
export async function listAiTraces(workspaceId: string | null, filter: AiTraceFilter = {}) {
  const limit = Math.min(Math.max(filter.limit ?? 30, 1), 100);
  const where: Prisma.AiTraceWhereInput = {};
  if (workspaceId) where.workspaceId = workspaceId;
  if (filter.feature) where.feature = filter.feature;
  if (filter.failedOnly) where.ok = false;
  const q = filter.q?.trim();
  if (q) {
    where.OR = [
      { inputPreview: { contains: q, mode: "insensitive" } },
      { outputPreview: { contains: q, mode: "insensitive" } },
    ];
  }
  if (filter.before) {
    const cursor = await prisma.aiTrace.findUnique({ where: { id: filter.before }, select: { createdAt: true } });
    if (cursor) where.createdAt = { lt: cursor.createdAt };
  }
  const [rows, features] = await Promise.all([
    prisma.aiTrace.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit + 1,
      select: {
        id: true, workspaceId: true, clientId: true, turnId: true, kind: true, feature: true, model: true,
        inputPreview: true, outputPreview: true, stopReason: true, ok: true, status: true, error: true,
        inputTokens: true, outputTokens: true, durationMs: true, createdAt: true,
      },
    }),
    prisma.aiTrace.findMany({ where: workspaceId ? { workspaceId } : {}, distinct: ["feature"], select: { feature: true }, orderBy: { feature: "asc" } }),
  ]);
  const page = rows.slice(0, limit);
  const names = await clientNames(page.map((row) => row.clientId ?? ""));
  return {
    enabled: aiTraceEnabled(),
    keptDays: aiTraceDays(),
    scope: workspaceId ? ("workspace" as const) : ("all" as const),
    features: features.map((row) => row.feature).filter(Boolean),
    more: rows.length > limit,
    traces: page.map((row) => {
      const client = row.clientId ? names.get(row.clientId) : undefined;
      return {
        ...row,
        createdAt: row.createdAt.toISOString(),
        createdIst: istStamp(row.createdAt),
        clientName: client?.name ?? "",
        clientPhone: client?.phone ?? "",
        workspace: client?.workspace ?? "",
      };
    }),
  };
}

/** One call in full, with the other calls made for the same incoming message. */
export async function getAiTrace(workspaceId: string | null, id: string) {
  const trace = await prisma.aiTrace.findFirst({ where: { id, ...(workspaceId ? { workspaceId } : {}) } });
  if (!trace) return null;
  const siblings = trace.turnId
    ? await prisma.aiTrace.findMany({
        where: { turnId: trace.turnId, ...(workspaceId ? { workspaceId } : {}) },
        orderBy: { createdAt: "asc" },
        select: { id: true, feature: true, model: true, ok: true, durationMs: true, createdAt: true },
      })
    : [];
  return {
    ...trace,
    createdAt: trace.createdAt.toISOString(),
    createdIst: istStamp(trace.createdAt),
    turn: siblings.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
  };
}
