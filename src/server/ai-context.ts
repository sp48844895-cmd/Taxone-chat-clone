import type { WorkspaceAiContext } from "@/lib/ai/few-shot";
import { retrieveRagContext } from "@/lib/ai/rag";
import { prisma } from "@/lib/db";
import type { FetchLike } from "@/lib/desk/nlu-ai";

const DEFAULT_UNITS = ["pcs", "kg", "g", "ltr", "ml", "bag", "box", "pkt", "dozen", "bottle"];

/**
 * Loads live workspace context (Parties, Stock Items with units/packs, Units, recent messages)
 * from PostgreSQL and enriches with top semantic hits from Qdrant + Voyage AI RAG.
 * Never throws if Qdrant/Voyage is unavailable.
 */
export async function buildWorkspaceAiContext(
  clientId: string,
  workspaceId: string,
  queryText: string,
  options: { includeHistory?: boolean; includeRag?: boolean; fetchImpl?: FetchLike } = {},
): Promise<WorkspaceAiContext> {
  const [parties, items, recent, ragHits] = await Promise.all([
    prisma.party.findMany({
      where: { clientId },
      select: { name: true },
      orderBy: { updatedAt: "desc" },
      take: 50,
    }),
    prisma.stockItem.findMany({
      where: { clientId },
      select: { name: true, unit: true, packUnit: true, packSize: true, aliases: true },
      orderBy: { updatedAt: "desc" },
      take: 50,
    }),
    options.includeHistory === false
      ? Promise.resolve([])
      : prisma.message.findMany({
          where: { clientId },
          select: { direction: true, body: true },
          orderBy: { createdAt: "desc" },
          take: 6,
        }),
    options.includeRag === false
      ? Promise.resolve([])
      : retrieveRagContext(queryText, { workspaceId, limit: 4, fetchImpl: options.fetchImpl }).catch(() => []),
  ]);

  const unitSet = new Set<string>(DEFAULT_UNITS);
  for (const item of items) {
    if (item.unit) unitSet.add(item.unit);
    if (item.packUnit) unitSet.add(item.packUnit);
  }

  return {
    parties: parties.map((p) => p.name).filter(Boolean),
    stockItems: items.map((i) => ({
      name: i.name,
      unit: i.unit || undefined,
      packUnit: i.packUnit || null,
      packSize: i.packSize ? Number(i.packSize) : null,
      aliases: i.aliases?.length ? i.aliases : undefined,
    })),
    units: Array.from(unitSet),
    recentMessages: recent
      .reverse()
      .filter((m) => typeof m.body === "string" && m.body.trim().length > 0)
      .map((m) => ({
        from: m.direction === "INBOUND" ? ("customer" as const) : ("bot" as const),
        text: m.body.slice(0, 200),
      })),
    ragSnippets: ragHits.map((h) => h.text),
  };
}
