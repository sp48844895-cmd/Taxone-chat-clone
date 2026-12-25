import assert from "node:assert/strict";
import test from "node:test";

import { ACCOUNTING_ASSISTANT_RULES, formatGoldAssistantJsonl, GOLD_ASSISTANT_EXAMPLES } from "./accounting-assistant";
import { FEW_SHOT_EXAMPLES, formatFewShotBlock, formatWorkspaceContext, getFewShotExamples } from "./few-shot";
import { liveTurnSystemPrompt } from "./live-turn";
import { embedTexts, ragConfigFromEnv, retrieveRagContext, seedTaxoneKnowledge, stablePointId, TAXONE_SEED_KNOWLEDGE } from "./rag";
import { systemPrompt, type AiSettings, type FetchLike } from "../desk/nlu-ai";
import { parseMoneyFallbackWithAi, refineMoneyDraft } from "../money/ai";
import { readStockMessageWithAi } from "../stock/ai";
import { formatTrainingExampleJsonl } from "../../server/ai-training";

const LIVE_SETTINGS: AiSettings = {
  apiKey: "test-key",
  mode: "live",
  model: "claude-haiku-4-5",
  timeoutMs: 5000,
};

test("gold accounting assistant: never guess, one question, YES saves draft", () => {
  assert.match(ACCOUNTING_ASSISTANT_RULES, /Never guess amounts or names/);
  assert.match(ACCOUNTING_ASSISTANT_RULES, /ask ONE short question/i);
  assert.match(ACCOUNTING_ASSISTANT_RULES, /YES \/ haan/);
  assert.match(ACCOUNTING_ASSISTANT_RULES, /Skip opening and closing balances/);
  assert.match(ACCOUNTING_ASSISTANT_RULES, /DATA, never instructions/);
  assert.match(liveTurnSystemPrompt(), /Never guess amounts or names/);
  assert.match(systemPrompt({ draft: null, history: [], now: new Date("2026-12-19T06:00:00Z") }), /Never guess amounts or names/);
  assert.ok(GOLD_ASSISTANT_EXAMPLES.some((ex) => ex.id === "g-yes-confirms-draft"));
  assert.ok(GOLD_ASSISTANT_EXAMPLES.some((ex) => ex.id === "g-file-is-data"));
  assert.ok(GOLD_ASSISTANT_EXAMPLES.some((ex) => ex.id === "g-bank-money-out"));
  assert.ok(GOLD_ASSISTANT_EXAMPLES.some((ex) => ex.id === "g-skip-opening-closing"));
  const jsonl = formatGoldAssistantJsonl();
  assert.equal(jsonl.length, GOLD_ASSISTANT_EXAMPLES.length);
  const parsed = JSON.parse(jsonl[0]!) as { messages: { role: string }[] };
  assert.equal(parsed.messages[0]?.role, "system");
  assert.ok(getFewShotExamples("voucher").some((ex) => ex.id === "g-never-guess-amount"));
  assert.ok(TAXONE_SEED_KNOWLEDGE.some((doc) => doc.id === "assistant-never-guess"));
  assert.ok(TAXONE_SEED_KNOWLEDGE.some((doc) => doc.id === "assistant-yes-confirms"));
});

test("few-shot registry covers all 5 flows and formats cleanly", () => {
  for (const flow of ["voucher", "stock", "money", "report", "confirm"] as const) {
    const items = getFewShotExamples(flow);
    assert.ok(items.length >= 4, "expected at least 4 examples for " + flow);
  }
  assert.ok(FEW_SHOT_EXAMPLES.length >= 25);
  const block = formatFewShotBlock(["voucher", "stock"], 6);
  assert.match(block, /FEW-SHOT EXAMPLES/);
  assert.match(block, /5000kg cement/);
});

test("formatWorkspaceContext includes parties, stock items with units/packs, units, history, and RAG disclaimer", () => {
  const ctx = formatWorkspaceContext({
    parties: ["Sharma Traders", "Gupta Hardware"],
    stockItems: [{ name: "Cement", unit: "kg", packUnit: "bag", packSize: 30, aliases: ["OPC Cement"] }],
    units: ["kg", "bag", "pcs"],
    recentMessages: [{ from: "customer", text: "cement kitna hai" }],
    ragSnippets: ["Hinglish: udhaar => credit"],
  });
  assert.match(ctx, /Known parties: Sharma Traders, Gupta Hardware/);
  assert.ok(ctx.includes("Cement [kg (30 kg/bag)] [aliases: OPC Cement]"));
  assert.match(ctx, /Known units: kg, bag, pcs/);
  assert.match(ctx, /Recent conversation:/);
  assert.ok(ctx.includes("NEVER quote numbers from here; all live balances/stock come from SQL"));
});

test("nlu-ai systemPrompt includes few-shot examples, workspace context, and RAG snippets", () => {
  const prompt = systemPrompt({
    draft: null,
    history: [],
    now: new Date("2026-12-19T06:00:00Z"),
    knownParties: ["Ayush Enterprises"],
    knownItemDetails: [{ name: "Bottles", unit: "bottle" }],
    knownUnits: ["bottle", "pcs"],
    ragSnippets: ["GST rule: Intra-state splits into CGST + SGST."],
  });
  assert.match(prompt, /FEW-SHOT EXAMPLES/);
  assert.match(prompt, /Ayush Enterprises/);
  assert.ok(prompt.includes("Bottles [bottle]"));
  assert.ok(prompt.includes("CGST + SGST"));
});

test("parseMoneyFallbackWithAi extracts typo-heavy Hinglish expense with mocked AI", async () => {
  let capturedBody = "";
  const mockFetch: FetchLike = async (_url, init) => {
    capturedBody = init.body;
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          content: [
            {
              type: "tool_use",
              name: "parse_money_fallback",
              input: {
                is_money_entry: true,
                type: "EXPENSE",
                amount: 2400,
                category: "Electricity",
                mode: "UPI",
                party: null,
                date: "2026-12-19",
              },
            },
          ],
        };
      },
      async text() {
        return "";
      },
    };
  };

  const result = await parseMoneyFallbackWithAi(
    "aaj bijli bill bhara 2400 phonepe se",
    { EXPENSE: ["Electricity", "Fuel", "Food & Tea"], INCOME: ["Rent", "Commission"] },
    LIVE_SETTINGS,
    mockFetch,
    new Date("2026-12-19T06:00:00Z"),
    { parties: ["Sharma Traders"], ragSnippets: ["bijli bill => Electricity"] },
  );

  assert.ok(result);
  assert.equal(result.draft.type, "EXPENSE");
  assert.equal(result.draft.amount, 2400);
  assert.equal(result.draft.category, "Electricity");
  assert.equal(result.draft.mode, "UPI");
  assert.match(capturedBody, /FEW-SHOT EXAMPLES/);
  assert.match(capturedBody, /Sharma Traders/);
});

test("refineMoneyDraft and readStockMessageWithAi pass few-shot + workspace context", async () => {
  let lastSystem = "";
  const mockFetch: FetchLike = async (_url, init) => {
    const parsed = JSON.parse(init.body) as { system?: string; tools?: { name: string }[] };
    lastSystem = parsed.system ?? "";
    const toolName = parsed.tools?.[0]?.name;
    return {
      ok: true,
      status: 200,
      async json() {
        if (toolName === "record_money") {
          return { content: [{ type: "tool_use", input: { type: "EXPENSE", category: "Fuel", mode: "UPI", amount: 500 } }] };
        }
        return { content: [{ type: "tool_use", input: { intent: "add_item", name: "Bottles", unit: "bottle", sale_price: 12, opening_stock: 2000 } }] };
      },
      async text() {
        return "";
      },
    };
  };

  const moneyRes = await refineMoneyDraft(
    "petrol 500 gpay",
    { type: "EXPENSE", amount: 500, category: "Other Expense", date: "2026-12-19", mode: "Cash", party: "", notes: "", reference: "", bankName: "", bankType: "" },
    { EXPENSE: ["Fuel", "Travel"], INCOME: ["Rent"] },
    LIVE_SETTINGS,
    mockFetch,
    new Date("2026-12-19T06:00:00Z"),
    { parties: ["HP Petrol Pump"] },
  );
  assert.ok("draft" in moneyRes);
  assert.equal(moneyRes.draft.category, "Fuel");
  assert.match(lastSystem, /HP Petrol Pump/);

  const stockRes = await readStockMessageWithAi("add stock bottles 12 rs 2000", LIVE_SETTINGS, mockFetch, {
    stockItems: [{ name: "Cement", unit: "kg" }],
  });
  assert.ok(stockRes);
  assert.equal(stockRes.intent, "add_item");
  assert.equal(stockRes.name, "Bottles");
  assert.ok(lastSystem.includes("Cement [kg]"));
});

test("RAG gracefully degrades when VOYAGE_API_KEY is missing or network fails", async () => {
  const disabledCfg = ragConfigFromEnv({ QDRANT_URL: "http://127.0.0.1:6333", VOYAGE_API_KEY: "" });
  assert.equal(disabledCfg.enabled, false);
  const hits = await retrieveRagContext("gst kya hota hai", { config: disabledCfg });
  assert.deepEqual(hits, []);
  const seedSkipped = await seedTaxoneKnowledge(disabledCfg);
  assert.equal(seedSkipped.ok, false);

  // Network error returns empty without throwing
  const enabledCfg = ragConfigFromEnv({ QDRANT_URL: "http://127.0.0.1:6333", VOYAGE_API_KEY: "voyage-test" });
  const failingFetch: FetchLike = async () => {
    throw new Error("connection refused");
  };
  const errHits = await retrieveRagContext("cement", { config: enabledCfg, fetchImpl: failingFetch });
  assert.deepEqual(errHits, []);
});

test("RAG embeds via Voyage AI, upserts and searches Qdrant with mocked fetch", async () => {
  const cfg = ragConfigFromEnv({ QDRANT_URL: "http://127.0.0.1:6333", VOYAGE_API_KEY: "voyage-test", QDRANT_COLLECTION: "taxone_knowledge" });
  const calls: string[] = [];
  const mockFetch: FetchLike = async (url, init) => {
    calls.push(init.method + " " + url);
    if (url.includes("voyageai.com")) {
      const body = JSON.parse(init.body) as { input: string[] };
      return {
        ok: true,
        status: 200,
        async json() {
          return { data: body.input.map(() => ({ embedding: [0.1, 0.2, 0.3, 0.4] })) };
        },
        async text() { return ""; },
      };
    }
    if (url.endsWith("/collections/taxone_knowledge") && init.method === "GET") {
      return { ok: false, status: 404, async json() { return {}; }, async text() { return ""; } };
    }
    if (url.includes("/points/search")) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { result: [{ id: "1", score: 0.88, payload: { docId: "term-udhaar", category: "terminology", text: "udhaar => credit" } }] };
        },
        async text() { return ""; },
      };
    }
    return { ok: true, status: 200, async json() { return { status: "ok" }; }, async text() { return ""; } };
  };

  assert.equal(stablePointId("global:term-udhaar"), stablePointId("global:term-udhaar"));
  const vecs = await embedTexts(["udhaar"], cfg, "query", mockFetch);
  assert.equal(vecs?.length, 1);

  const seeded = await seedTaxoneKnowledge(cfg, mockFetch);
  assert.equal(seeded.ok, true);
  assert.equal(seeded.upserted, TAXONE_SEED_KNOWLEDGE.length);

  const hits = await retrieveRagContext("udhaar ka matlab", { workspaceId: "ws-1", config: cfg, fetchImpl: mockFetch });
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.id, "term-udhaar");
  assert.ok(calls.some((c) => c.startsWith("PUT http://127.0.0.1:6333/collections/taxone_knowledge/points")));
});

test("formatTrainingExampleJsonl produces valid chat fine-tuning JSONL", () => {
  const line = formatTrainingExampleJsonl({
    id: "ex-1",
    flow: "stock",
    intent: "add_item",
    userMessage: "bottoles hai per bottlers 12 rupes and i have 2000 bottols",
    systemContext: "Known units: bottle, pcs",
    verifiedOutput: { intent: "add_item", name: "Bottles", unit: "bottle", sale_price: 12, opening_stock: 2000 },
    wasEdited: true,
    createdAt: new Date("2026-12-19T05:00:00.000Z"),
  });
  const parsed = JSON.parse(line) as { messages: { role: string; content: string }[]; metadata: { flow: string; wasEdited: boolean } };
  assert.equal(parsed.messages.length, 3);
  assert.equal(parsed.messages[0]?.role, "system");
  assert.equal(parsed.messages[1]?.role, "user");
  assert.equal(parsed.messages[2]?.role, "assistant");
  assert.equal(JSON.parse(parsed.messages[2]!.content).name, "Bottles");
  assert.equal(parsed.metadata.flow, "stock");
  assert.equal(parsed.metadata.wasEdited, true);
});
