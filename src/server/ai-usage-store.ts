import "server-only";

import { prisma } from "@/lib/db";
import { setAiUsageSink } from "@/lib/ai-usage/record";
import { meterAiUsage } from "@/server/credits";

/** Saves AI usage rows in the database. Imported for its side effect by the flows that call AI. */
setAiUsageSink(async (row) => {
  await prisma.aiUsage.create({ data: row });
  // The same call is metered into the business's credits.
  await meterAiUsage(row.workspaceId, Number(row.costInr) || 0, row.feature || row.kind);
});
