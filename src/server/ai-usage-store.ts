import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { setAiTraceSink, setAiUsageSink } from "@/lib/ai-usage/record";
import { meterAiUsage } from "@/server/credits";

/** Saves AI usage rows in the database. Imported for its side effect by the flows that call AI. */
setAiUsageSink(async (row) => {
  await prisma.aiUsage.create({ data: row });
  // The same call is metered into the business's credits.
  await meterAiUsage(row.workspaceId, Number(row.costInr) || 0, row.feature || row.kind);
});

const HOUR_MS = 3_600_000;
const pruneState = globalThis as unknown as { __aiTracePrunedAt?: number };

/** Days a trace is kept. AI_TRACE_DAYS, 30 when unset. */
export function aiTraceDays(env: Record<string, string | undefined> = process.env): number {
  const value = Number((env.AI_TRACE_DAYS ?? "").trim());
  return Number.isFinite(value) && value >= 1 ? Math.min(Math.round(value), 365) : 30;
}

/** Saves each model call's request and answer, and clears out old ones about once an hour. */
setAiTraceSink(async (row) => {
  await prisma.aiTrace.create({
    data: {
      ...row,
      request: row.request as Prisma.InputJsonValue,
      response: row.response === null || row.response === undefined ? undefined : (row.response as Prisma.InputJsonValue),
    },
  });
  const now = Date.now();
  if (now - (pruneState.__aiTracePrunedAt ?? 0) > HOUR_MS) {
    pruneState.__aiTracePrunedAt = now;
    await prisma.aiTrace.deleteMany({ where: { createdAt: { lt: new Date(now - aiTraceDays() * 24 * HOUR_MS) } } });
  }
});
