import assert from "node:assert/strict";
import test from "node:test";

import { costOf, priceFor, readUsage, usdInrRate } from "./pricing";
import { aiFetch, documentKind, setAiUsageSink, withAiUsageContext, type AiUsageRow } from "./record";
import { readDocumentWithAi } from "@/lib/desk/doc-extract";
import { understandMessage } from "@/lib/desk/nlu-ai";

test("cost uses the official price of each model", () => {
  // Sonnet 4.6: $3 in, $15 out per million tokens.
  const sonnet = costOf("claude-sonnet-4-6", { inputTokens: 1_000_000, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 }, 92);
  assert.equal(sonnet.usd, 18);
  assert.equal(sonnet.inr, 1656);
  // Haiku 4.5: $1 in, $5 out, $0.10 cache read, $1.25 cache write.
  const haiku = costOf("claude-haiku-4-5", { inputTokens: 2000, outputTokens: 100, cacheReadTokens: 1000, cacheWriteTokens: 1000 }, 90);
  assert.equal(haiku.usd, 0.00385);
  assert.equal(haiku.inr, 0.3465);
  assert.equal(priceFor("claude-haiku-4-5-20251001").known, true);
  assert.equal(priceFor("claude-haiku-4-5-20251001").price.input, 1);
  assert.equal(priceFor("some-new-model").known, false);
});

test("dollar to rupee rate comes from USD_INR_RATE, else 92", () => {
  assert.equal(usdInrRate({}), 92);
  assert.equal(usdInrRate({ USD_INR_RATE: "88.5" }), 88.5);
  assert.equal(usdInrRate({ USD_INR_RATE: "abc" }), 92);
  assert.equal(usdInrRate({ USD_INR_RATE: "-1" }), 92);
});

test("usage is read from the response, missing fields count as zero", () => {
  assert.deepEqual(readUsage({ usage: { input_tokens: 1200, output_tokens: 80, cache_read_input_tokens: 5 } }), { inputTokens: 1200, outputTokens: 80, cacheReadTokens: 5, cacheWriteTokens: 0 });
  assert.deepEqual(readUsage({}), { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
});

test("document kind follows the file mime type", () => {
  assert.equal(documentKind({ doc: { type: "document", media_type: "application/pdf" } }), "pdf-analyse");
  assert.equal(documentKind({ doc: { type: "image", media_type: "image/jpeg" } }), "image-analyse");
  assert.equal(documentKind({ doc: { type: "image", media_type: "image/png" } }), "image-analyse");
  assert.equal(documentKind({ sheetText: "a,b" }), "excel-analyse");
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

test("a recorded call keeps tokens, cost, kind and client, and never the prompt", async () => {
  const rows: AiUsageRow[] = [];
  setAiUsageSink(async (row) => { rows.push(row); });
  const fake = async () => ({ ok: true, status: 200, text: async () => "", json: async () => ({ model: "claude-sonnet-4-6", content: [], usage: { input_tokens: 1500, output_tokens: 60 } }) });
  await withAiUsageContext({ workspaceId: "w1", clientId: "c1" }, async () => {
    const response = await aiFetch("message-parse", "understand-message", fake, "https://example.test", { method: "POST", headers: { "x-api-key": "secret-key" }, body: JSON.stringify({ model: "claude-sonnet-4-6", messages: [{ role: "user", content: "private message" }] }) });
    assert.equal(response.ok, true);
    const payload = (await response.json()) as { content: unknown[] };
    assert.deepEqual(payload.content, []);
  });
  await tick();
  assert.equal(rows.length, 1);
  const row = rows[0]!;
  assert.equal(row.kind, "message-parse");
  assert.equal(row.workspaceId, "w1");
  assert.equal(row.clientId, "c1");
  assert.equal(row.inputTokens, 1500);
  assert.equal(row.outputTokens, 60);
  assert.equal(row.costUsd, 0.0054);
  assert.equal(row.ok, true);
  assert.ok(!JSON.stringify(row).includes("private message"));
  assert.ok(!JSON.stringify(row).includes("secret-key"));
  setAiUsageSink(null);
});

test("failed calls are recorded, and a broken usage write never breaks the call", async () => {
  const rows: AiUsageRow[] = [];
  setAiUsageSink(async (row) => { rows.push(row); throw new Error("db down"); });
  const down = async () => ({ ok: false, status: 529, text: async () => "overloaded", json: async () => ({}) });
  const response = await aiFetch("pdf-analyse", "document-read", down, "u", { method: "POST", headers: {}, body: JSON.stringify({ model: "claude-haiku-4-5" }) });
  assert.equal(response.status, 529);
  const boom = async () => { throw new Error("network"); };
  await assert.rejects(() => aiFetch("image-analyse", "document-read", boom, "u", { method: "POST", headers: {}, body: "{}" }));
  await tick();
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => [row.kind, row.ok, row.error]), [["pdf-analyse", false, "HTTP 529"], ["image-analyse", false, "Error: network"]]);
  setAiUsageSink(async () => { throw new Error("db down"); });
  const ok = async () => ({ ok: true, status: 200, text: async () => "", json: async () => ({ usage: { input_tokens: 1 } }) });
  const fine = await aiFetch("excel-analyse", "document-read", ok, "u", { method: "POST", headers: {}, body: JSON.stringify({ model: "claude-sonnet-4-6" }) });
  assert.deepEqual(await fine.json(), { usage: { input_tokens: 1 } });
  setAiUsageSink(null);
});

test("the message reader and the document reader record their kind", async () => {
  const rows: AiUsageRow[] = [];
  setAiUsageSink(async (row) => { rows.push(row); });
  const settings = { apiKey: "k", mode: "live", model: "", timeoutMs: 1000 };
  const nlu = async () => ({ ok: true, status: 200, text: async () => "", json: async () => ({ content: [{ type: "tool_use", input: { intent: "sale", party: "Ayush", amount: 100 } }], usage: { input_tokens: 900, output_tokens: 40 } }) });
  await understandMessage("Ayush ko 100 sale", { draft: null, history: [], now: new Date() }, { settings, fetchImpl: nlu });
  const doc = async () => ({ ok: true, status: 200, text: async () => "", json: async () => ({ content: [{ type: "tool_use", input: { readable: true, entries: [] } }], usage: { input_tokens: 3000, output_tokens: 200 } }) });
  const base = { ownName: "X", ownGstin: "", hint: "", now: new Date() };
  await readDocumentWithAi(settings, doc, { doc: { type: "document", media_type: "application/pdf", data: "QUJD" }, ...base });
  await readDocumentWithAi(settings, doc, { doc: { type: "image", media_type: "image/jpeg", data: "QUJD" }, ...base });
  await readDocumentWithAi(settings, doc, { sheetText: "date,party,amount", ...base });
  await tick();
  assert.deepEqual(rows.map((row) => row.kind), ["message-parse", "pdf-analyse", "image-analyse", "excel-analyse"]);
  assert.equal(rows[1]!.inputTokens, 3000);
  setAiUsageSink(null);
});
