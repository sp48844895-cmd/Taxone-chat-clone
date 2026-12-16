import "server-only";

import { prisma } from "@/lib/db";
import { setAiUsageSink } from "@/lib/ai-usage/record";

/** Saves AI usage rows in the database. Imported for its side effect by the flows that call AI. */
setAiUsageSink((row) => prisma.aiUsage.create({ data: row }));
