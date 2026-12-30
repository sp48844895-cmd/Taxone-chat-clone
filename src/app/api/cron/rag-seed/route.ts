import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { ragConfigFromEnv, retrieveRagContext, seedTaxoneKnowledge, TAXONE_SEED_KNOWLEDGE } from "@/lib/ai/rag";

function authorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (secret.length < 16 || given.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(secret));
}

/**
 * Loads the built-in knowledge entries into the vector store and runs one test
 * search, so a server that only has the built app can refresh the entries after
 * a release and see that search answers. The same as `npm run rag:seed`.
 * Safe to repeat: an entry is overwritten, never duplicated. Called with the CRON_SECRET.
 */
export async function POST(request: Request) {
  if (!authorised(request)) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const config = ragConfigFromEnv();
  if (!config.enabled) {
    return NextResponse.json({ enabled: false, reason: "Vector search is off: set VOYAGE_API_KEY and QDRANT_URL (and do not set RAG_ENABLED=false)." }, { status: 409 });
  }
  const seeded = await seedTaxoneKnowledge({ ...config, timeoutMs: 15000 });
  const probe = await retrieveRagContext("udhaar ka matlab kya hai", { config: { ...config, timeoutMs: 10000 }, limit: 3 });
  return NextResponse.json(
    {
      enabled: true,
      collection: config.collection,
      entries: TAXONE_SEED_KNOWLEDGE.length,
      seeded,
      search: { ok: probe.length > 0, hits: probe.map((hit) => ({ id: hit.id, score: Math.round(hit.score * 1000) / 1000 })) },
    },
    { status: seeded.ok && probe.length > 0 ? 200 : 502 },
  );
}
