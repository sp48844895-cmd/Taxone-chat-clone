import "server-only";

import { prisma } from "@/lib/db";
import { usdInrRate } from "@/lib/ai-usage/pricing";

const IST_OFFSET_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

/** Midnight in India of the day that holds this moment, as a UTC instant. */
function istDayStart(at: Date): Date {
  const shifted = at.getTime() + IST_OFFSET_MS;
  return new Date(Math.floor(shifted / DAY_MS) * DAY_MS - IST_OFFSET_MS);
}

function istDate(at: Date): string {
  return new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export const KIND_LABELS: Record<string, string> = {
  "message-parse": "Incoming message (understanding)",
  reply: "Bot reply",
  "pdf-analyse": "PDF analysed",
  "image-analyse": "JPG / image analysed",
  "excel-analyse": "Excel / CSV analysed",
  other: "Other AI call",
};

const KIND_ORDER = ["message-parse", "reply", "pdf-analyse", "image-analyse", "excel-analyse", "other"];

type Totals = { calls: number; failed: number; inputTokens: number; outputTokens: number; tokens: number; usd: number; inr: number };

const empty = (): Totals => ({ calls: 0, failed: 0, inputTokens: 0, outputTokens: 0, tokens: 0, usd: 0, inr: 0 });

const num = (value: unknown) => (value == null ? 0 : Number(value));
const r8 = (value: number) => Math.round(value * 1e8) / 1e8;

function add(target: Totals, row: { ok: boolean; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; costUsd: unknown; costInr: unknown }) {
  target.calls += 1;
  if (!row.ok) target.failed += 1;
  target.inputTokens += row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens;
  target.outputTokens += row.outputTokens;
  target.tokens += row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
  target.usd += num(row.costUsd);
  target.inr += num(row.costInr);
}

function finish(total: Totals): Totals {
  return { ...total, usd: r8(total.usd), inr: r8(total.inr) };
}

/**
 * Everything the AI usage page shows.
 * workspaceId null = every workspace (platform admin); otherwise that workspace plus calls with no workspace recorded.
 */
export async function aiUsageSummary(workspaceId: string | null, now = new Date()) {
  const scope = workspaceId ? { OR: [{ workspaceId }, { workspaceId: null }] } : {};
  const todayStart = istDayStart(now);
  const weekStart = new Date(todayStart.getTime() - 6 * DAY_MS);
  const monthStart = istDayStart(new Date(istDate(now).slice(0, 8) + "01T12:00:00+05:30"));
  const chartStart = new Date(todayStart.getTime() - 29 * DAY_MS);

  const rows = await prisma.aiUsage.findMany({
    where: scope,
    select: {
      workspaceId: true, clientId: true, model: true, kind: true, feature: true, ok: true,
      inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true,
      costUsd: true, costInr: true, createdAt: true,
    },
    orderBy: { createdAt: "asc" },
  });

  const periods = { today: empty(), week: empty(), month: empty(), all: empty() };
  const kinds = new Map<string, Totals>();
  const models = new Map<string, Totals>();
  const features = new Map<string, Totals>();
  const clients = new Map<string, Totals>();
  const days = new Map<string, Totals>();
  for (let i = 0; i < 30; i++) days.set(istDate(new Date(chartStart.getTime() + i * DAY_MS + 1000)), empty());

  for (const row of rows) {
    add(periods.all, row);
    if (row.createdAt >= todayStart) add(periods.today, row);
    if (row.createdAt >= weekStart) add(periods.week, row);
    if (row.createdAt >= monthStart) add(periods.month, row);
    for (const [map, key] of [[kinds, row.kind], [models, row.model || "(unknown)"], [features, row.feature || "(unknown)"]] as const) {
      const total = map.get(key) ?? empty();
      add(total, row);
      map.set(key, total);
    }
    const clientKey = row.clientId ?? "";
    const clientTotal = clients.get(clientKey) ?? empty();
    add(clientTotal, row);
    clients.set(clientKey, clientTotal);
    const day = days.get(istDate(row.createdAt));
    if (day) add(day, row);
  }

  // Bot replies and incoming messages, to show cost per message and per reply.
  const messageScope = workspaceId ? { workspaceId } : {};
  const [inbound, replies, clientRows] = await Promise.all([
    prisma.message.groupBy({ by: ["type"], where: { ...messageScope, direction: "INBOUND" }, _count: { _all: true } }).catch(() => []),
    prisma.message.count({ where: { ...messageScope, direction: "OUTBOUND", authorId: null } }),
    prisma.client.findMany({ where: { id: { in: [...clients.keys()].filter(Boolean) } }, select: { id: true, name: true } }),
  ]);
  const inboundCount = inbound.reduce((sum, item) => sum + item._count._all, 0);
  const names = new Map(clientRows.map((client) => [client.id, client.name]));

  const kindRows = KIND_ORDER.filter((kind) => kind !== "other" || kinds.has("other")).map((kind) => {
    if (kind === "reply") {
      // Bot replies are written by the app from fixed text; no model is called to write them.
      return { kind, label: KIND_LABELS[kind]!, count: replies, calls: 0, avgTokens: 0, avgUsd: 0, avgInr: 0, totalUsd: 0, totalInr: 0, failed: 0, aiWritten: false };
    }
    const total = kinds.get(kind) ?? empty();
    const count = total.calls;
    return {
      kind,
      label: KIND_LABELS[kind] ?? kind,
      count,
      calls: count,
      avgTokens: count ? Math.round(total.tokens / count) : 0,
      avgUsd: count ? r8(total.usd / count) : 0,
      avgInr: count ? r8(total.inr / count) : 0,
      totalUsd: r8(total.usd),
      totalInr: r8(total.inr),
      failed: total.failed,
      aiWritten: true,
    };
  });
  for (const [kind, total] of kinds) {
    if (KIND_ORDER.includes(kind)) continue;
    kindRows.push({ kind, label: kind, count: total.calls, calls: total.calls, avgTokens: Math.round(total.tokens / total.calls), avgUsd: r8(total.usd / total.calls), avgInr: r8(total.inr / total.calls), totalUsd: r8(total.usd), totalInr: r8(total.inr), failed: total.failed, aiWritten: true });
  }

  const list = (map: Map<string, Totals>) =>
    [...map.entries()].map(([key, total]) => ({ key, ...finish(total), avgUsd: r8(total.usd / total.calls), avgInr: r8(total.inr / total.calls) })).sort((a, b) => b.usd - a.usd);

  return {
    rate: usdInrRate(),
    scope: workspaceId ? "workspace" : "all",
    periods: { today: finish(periods.today), week: finish(periods.week), month: finish(periods.month), all: finish(periods.all) },
    kinds: kindRows,
    perIncomingMessage: { count: inboundCount, avgUsd: inboundCount ? r8(periods.all.usd / inboundCount) : 0, avgInr: inboundCount ? r8(periods.all.inr / inboundCount) : 0 },
    perBotReply: { count: replies, avgUsd: 0, avgInr: 0 },
    models: list(models),
    features: list(features),
    clients: list(clients).map((item) => ({ ...item, name: item.key ? names.get(item.key) ?? "(deleted client)" : "(no client)" })),
    days: [...days.entries()].map(([date, total]) => ({ date, ...finish(total) })),
  };
}
