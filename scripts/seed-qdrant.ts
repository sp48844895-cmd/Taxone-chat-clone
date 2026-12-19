import { ragConfigFromEnv, seedTaxoneKnowledge } from "../src/lib/ai/rag";

async function main() {
  const cfg = ragConfigFromEnv();
  if (!cfg.enabled) {
    console.log("[seed-qdrant] Skipped: VOYAGE_API_KEY or QDRANT_URL is not configured.");
    process.exit(0);
  }
  const result = await seedTaxoneKnowledge({ ...cfg, timeoutMs: 15000 });
  if (!result.ok) {
    console.error("[seed-qdrant] Failed:", result.reason);
    process.exit(1);
  }
  console.log("[seed-qdrant] Seeded " + result.upserted + " Taxone knowledge entries into " + cfg.collection + " at " + cfg.qdrantUrl + ".");
}

main();
