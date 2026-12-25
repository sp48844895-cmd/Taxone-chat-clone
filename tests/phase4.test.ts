import test from "node:test";
import assert from "node:assert/strict";

import { selectModelTier } from "../src/lib/ai/model-router";
import { isFillerItemName, readStockCommand } from "../src/lib/stock/parse";
import { isCasualConversationMessage, routeMessageWithTools } from "../src/lib/ai/router";
import { checkRbacPermission, parseRoleCommand, STAFF_HIGH_VALUE_THRESHOLD_INR } from "../src/server/rbac";
import { extractBillFromImage, matchDuplicateBillRecord, transcribeVoiceNote } from "../src/server/media-intake";
import { enqueueWhatsAppInbound, runWithPerUserLock } from "../src/server/whatsapp-queue";
import { captureServerError, isSentryEnabled } from "../src/server/monitoring";

test("model-router splits simple messages to Haiku and complex/GST/OCR/voice/RAG to Sonnet", () => {
  assert.equal(selectModelTier("bhai kya haal hai").tier, "haiku");
  assert.equal(selectModelTier("Ramesh se 5000 cash mila").tier, "haiku");
  assert.equal(selectModelTier("mujhe ak stock add karna hai").tier, "haiku");

  assert.equal(selectModelTier("Ramesh ko 10000 ka sale plus 18% GST").tier, "sonnet");
  assert.equal(selectModelTier("bill photo", { isBillOcr: true }).tier, "sonnet");
  assert.equal(selectModelTier("Ramesh se 5000 mila", { isVoiceTranscript: true }).tier, "sonnet");
  assert.equal(selectModelTier("ITC kya hota hai?", { isRagQuestion: true }).tier, "sonnet");
  assert.equal(selectModelTier("Cement 10 bag 380, Sariya 20 kg 65, Sand 5 brass 4000").tier, "sonnet");
  assert.equal(selectModelTier("kyun debit hua samjhao").tier, "sonnet");
});

test("stock filler guard never treats ak/ek/mere/mujhe/k as item names", () => {
  for (const bad of ["ak", "ek", "k", "ko", "mere", "mujhe", "mere k", "mere ko", "naya", "stock", "item"]) {
    assert.equal(isFillerItemName(bad), true, "Expected filler: " + bad);
  }
  for (const good of ["Cement", "Ambuja Cement", "Maggi 70g", "PVC Pipe"]) {
    assert.equal(isFillerItemName(good), false, "Expected real item: " + good);
  }

  const cmd1 = readStockCommand("mujhe ak stock add karna hai", [], new Date());
  if (cmd1 && cmd1.kind === "add_item") {
    assert.equal(cmd1.spec.name, "", "Must NEVER set item name to 'ak'");
  }
  const cmd2 = readStockCommand("stock add karna hai mere k", [], new Date());
  if (cmd2 && cmd2.kind === "add_item") {
    assert.equal(cmd2.spec.name, "", "Must NEVER set item name to 'k' or 'mere'");
  }
  const cmd3 = readStockCommand("ek naya item dalna hai", [], new Date());
  if (cmd3 && cmd3.kind === "add_item") {
    assert.equal(cmd3.spec.name, "", "Must NEVER set item name to 'ek' or 'naya'");
  }
});

test("casual Hinglish messages are recognized and router rejects 'ak' item name even if AI slips", async () => {
  assert.equal(isCasualConversationMessage("bhai kya haal hai"), true);
  assert.equal(isCasualConversationMessage("tum kya kya kar sakte ho"), true);
  assert.equal(isCasualConversationMessage("mujhe samajh nahi aaya"), true);
  assert.equal(isCasualConversationMessage("Ramesh se 5000 cash mila"), false);

  const mockSlipFetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      content: [{ type: "tool_use", name: "draft_stock_add", input: { item_name: "ak" } }],
      usage: { input_tokens: 100, output_tokens: 20 },
    }),
    text: async () => "",
  });
  const res = await routeMessageWithTools({
    message: "mujhe ak stock add karna hai",
    liveContext: "",
    apiKey: "test-key",
    fetchImpl: mockSlipFetch,
  });
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.tool.name, "ask_user");
    assert.equal(res.tool.input.missing_field, "item_name");
    assert.equal(res.tier, "haiku");
  }
});

test("RBAC enforces OWNER / ACCOUNTANT / STAFF permissions accurately", () => {
  // STAFF allowed
  assert.equal(checkRbacPermission("STAFF", "check_stock").allowed, true);
  assert.equal(checkRbacPermission("STAFF", "draft_entry").allowed, true);
  assert.equal(checkRbacPermission("STAFF", "upload_media").allowed, true);
  assert.equal(checkRbacPermission("STAFF", "confirm_entry", { amountInr: 49999 }).allowed, true);

  // STAFF blocked
  assert.equal(checkRbacPermission("STAFF", "confirm_entry", { amountInr: STAFF_HIGH_VALUE_THRESHOLD_INR }).allowed, false);
  assert.equal(checkRbacPermission("STAFF", "reverse_entry").allowed, false);
  assert.equal(checkRbacPermission("STAFF", "view_pnl_cashflow").allowed, false);
  assert.equal(checkRbacPermission("STAFF", "toggle_kill_switch").allowed, false);
  assert.equal(checkRbacPermission("STAFF", "toggle_period_lock").allowed, false);
  assert.equal(checkRbacPermission("STAFF", "manage_roles").allowed, false);

  // ACCOUNTANT
  assert.equal(checkRbacPermission("ACCOUNTANT", "confirm_entry", { amountInr: 250000 }).allowed, true);
  assert.equal(checkRbacPermission("ACCOUNTANT", "reverse_entry").allowed, true);
  assert.equal(checkRbacPermission("ACCOUNTANT", "view_pnl_cashflow").allowed, true);
  assert.equal(checkRbacPermission("ACCOUNTANT", "toggle_kill_switch").allowed, false);
  assert.equal(checkRbacPermission("ACCOUNTANT", "manage_roles").allowed, false);

  // OWNER
  assert.equal(checkRbacPermission("OWNER", "toggle_kill_switch").allowed, true);
  assert.equal(checkRbacPermission("OWNER", "manage_roles").allowed, true);

  // Role command parser
  const setCmd = parseRoleCommand("role 9876543210 staff");
  assert.deepEqual(setCmd, { kind: "set_role", phone: "919876543210", role: "STAFF" });
  assert.deepEqual(parseRoleCommand("team roles"), { kind: "list_roles" });
  assert.equal(parseRoleCommand("Ramesh se 5000 mila"), null);
});

test("Bill Photo Vision OCR schema, Duplicate Bill Check, and Voice STT fallback", async () => {
  const existing = [
    { voucherNumber: "INV-2026-09", partyLedger: "Sharma Cement Agency", voucherDate: "2026-12-20", amount: "18500.00", narration: "Bill INV-2026-09" },
  ];
  const dupByBill = matchDuplicateBillRecord(
    { vendorName: "Sharma Cement Agency", billNumber: "INV-2026-09", billDate: "2026-12-20", totalAmount: 18500 },
    existing,
  );
  assert.equal(dupByBill.isDuplicate, true);
  assert.equal(dupByBill.reason, "vendor_and_bill_number");

  const dupByAmtDate = matchDuplicateBillRecord(
    { vendorName: "Sharma Cement Agency", billNumber: "NEW-99", billDate: "2026-12-20", totalAmount: 18500 },
    existing,
  );
  assert.equal(dupByAmtDate.isDuplicate, true);
  assert.equal(dupByAmtDate.reason, "vendor_amount_date");

  const fresh = matchDuplicateBillRecord(
    { vendorName: "Verma Hardware", billNumber: "VH-01", billDate: "2026-12-20", totalAmount: 5000 },
    existing,
  );
  assert.equal(fresh.isDuplicate, false);

  const visionRes = await extractBillFromImage(Buffer.from("fake-jpg"), "image/jpeg", {
    apiKey: "test-key",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              vendorName: "Sharma Cement Agency",
              billNumber: "INV-2026-09",
              billDate: "2026-12-20",
              items: [{ name: "Cement", qty: 50, unit: "bag", rate: 370, amount: 18500 }],
              subtotal: 15678,
              gstAmount: 2822,
              totalAmount: 18500,
              gstin: "22AAAAA0000A1Z5",
              type: "purchase",
            }),
          },
        ],
      }),
      text: async () => "",
    }),
  });
  assert.equal(visionRes.ok, true);
  if (visionRes.ok) {
    assert.equal(visionRes.data.vendorName, "Sharma Cement Agency");
    assert.equal(visionRes.data.totalAmount, 18500);
  }

  // Voice STT fallback when no key configured
  const sttNoKey = await transcribeVoiceNote(Buffer.from("ogg"), "audio/ogg", { env: {} });
  assert.equal(sttNoKey.ok, false);
  if (!sttNoKey.ok) assert.equal(sttNoKey.reason, "stt_not_configured");

  // Voice STT success with Whisper mock
  const sttOk = await transcribeVoiceNote(Buffer.from("ogg"), "audio/ogg", {
    env: { OPENAI_API_KEY: "test-openai" },
    fetchImpl: (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ text: "Ramesh se 5000 cash mila" }),
    })) as unknown as typeof fetch,
  });
  assert.equal(sttOk.ok, true);
  if (sttOk.ok) assert.equal(sttOk.text, "Ramesh se 5000 cash mila");
});

test("Per-user queue serializes concurrent messages for same user (concurrency 1) without Redis", async () => {
  const order: string[] = [];
  await Promise.all([
    runWithPerUserLock("919999999999", async () => {
      order.push("start-1");
      await new Promise((r) => setTimeout(r, 25));
      order.push("end-1");
    }),
    runWithPerUserLock("919999999999", async () => {
      order.push("start-2");
      order.push("end-2");
    }),
  ]);
  assert.deepEqual(order, ["start-1", "end-1", "start-2", "end-2"]);

  // enqueueWhatsAppInbound falls back cleanly to in_process_mutex when REDIS_URL is unset
  const prevRedis = process.env.REDIS_URL;
  delete process.env.REDIS_URL;
  let processed = false;
  const res = await enqueueWhatsAppInbound(
    "919999999999",
    { waMessageId: "wamid.test.1", from: "919999999999", profileName: "Test", timestamp: new Date(), content: { kind: "text", body: "hi" } },
    async () => {
      processed = true;
    },
  );
  if (prevRedis !== undefined) process.env.REDIS_URL = prevRedis;
  assert.equal(res.mode, "in_process_mutex");
  assert.equal(processed, true);
});

test("Sentry monitoring is safe no-op when SENTRY_DSN is unset", () => {
  assert.equal(isSentryEnabled({}), false);
  assert.equal(isSentryEnabled({ SENTRY_DSN: "https://abc@o1.ingest.sentry.io/1" }), true);
  assert.doesNotThrow(() => captureServerError(new Error("test"), { stage: "unit" }));
});

test("AI tool router default fetch reaches Anthropic (usage recorder wrapped correctly)", async () => {
  let called = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    called += 1;
    return new Response(JSON.stringify({ content: [{ type: "tool_use", name: "ask_user", input: { missing_field: "item_name", question: "Item ka naam?" } }], usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const res = await routeMessageWithTools({ message: "ak naya stock add karna hai mere ko", liveContext: "", apiKey: "test-key" });
    assert.equal(called, 1);
    assert.equal(res.ok, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("stock follow-up fallback: container words are the item name while the name is awaited", async () => {
  const { readAwaitedItemName } = await import("../src/lib/stock/natural");
  assert.deepEqual(readAwaitedItemName("bottles"), { name: "Bottles" });
  assert.deepEqual(readAwaitedItemName("bottle"), { name: "Bottle" });
  assert.equal(readAwaitedItemName("bottle mere item ka nam hai")?.name, "Bottle");
  assert.deepEqual(readAwaitedItemName("water bottle 20 rs 50 pcs"), { name: "Water Bottle", salePrice: 20, opening: 50, unit: "pcs" });
  assert.equal(readAwaitedItemName("nam"), null);
  for (const w of ["nam", "naam", "name", "mere", "mera", "meri", "hai"]) assert.equal(isFillerItemName(w), true, w);
  const start = readStockCommand("ak naya stock add karna hai mere ko", [], new Date());
  if (start?.kind === "add_item") assert.equal(Boolean(start.spec.name) && !isFillerItemName(start.spec.name), false);
});

test("Claude structured JSON follow-up NLU reads stock answers and drops filler names", async () => {
  const { extractStockFollowUpWithAI, extractVoucherFollowUpWithAI } = await import("../src/lib/ai/followup-nlu");
  const settings = { mode: "live", apiKey: "test-key", model: "", timeoutMs: 5000 } as never;
  const mock = (input: Record<string, unknown>) => (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ content: [{ type: "tool_use", input }], usage: { input_tokens: 50, output_tokens: 20 } }),
    text: async () => "",
  })) as never;
  const draft = { name: "", unit: "pcs" };
  const a = await extractStockFollowUpWithAI({ message: "bottles", draft, missingField: "item_name" }, { settings, fetchImpl: mock({ intent: "fill_fields", item_name: "Bottles", unit: null }) });
  assert.equal(a?.item_name, "Bottles");
  const b = await extractStockFollowUpWithAI({ message: "bottle mere item ka nam hai", draft, missingField: "item_name" }, { settings, fetchImpl: mock({ intent: "fill_fields", item_name: "Nam", unit: "bottle" }) });
  assert.equal(b?.item_name, null);
  const c = await extractStockFollowUpWithAI({ message: "water bottle 20 rs 50 pcs", draft, missingField: "item_name" }, { settings, fetchImpl: mock({ intent: "fill_fields", item_name: "water bottle", rate: 20, opening_stock: 50, unit: "pcs" }) });
  assert.deepEqual([c?.item_name, c?.rate, c?.opening_stock, c?.unit], ["Water Bottle", 20, 50, "pcs"]);
  const off = await extractStockFollowUpWithAI({ message: "bottles", draft, missingField: "item_name" }, { settings: { mode: "mock", apiKey: "", model: "", timeoutMs: 5000 } as never, fetchImpl: mock({}) });
  assert.equal(off, null);
  const v = await extractVoucherFollowUpWithAI({ message: "ramesh bhai hai", draft: { kind: "receipt" }, missingField: "party" }, { settings, fetchImpl: mock({ intent: "fill_fields", party: "ramesh bhai" }) });
  assert.equal(v?.party, "Ramesh Bhai");
});


test("live mode: exact controls only, and Claude JSON turn is parsed", async () => {
  const { exactControl, liveAiConfigured, understandLiveTurn } = await import("../src/lib/ai/live-turn");
  assert.equal(exactControl("haan"), "yes");
  assert.equal(exactControl("btn_confirm"), "yes");
  assert.equal(exactControl("Cancel"), "no");
  assert.equal(exactControl("bottles"), null);
  assert.equal(liveAiConfigured({ AI_MODE: "mock", ANTHROPIC_API_KEY: "x" }), false);
  assert.equal(liveAiConfigured({ AI_MODE: "live", ANTHROPIC_API_KEY: "x" }), true);
  const prev = { mode: process.env.AI_MODE, key: process.env.ANTHROPIC_API_KEY };
  process.env.AI_MODE = "live";
  process.env.ANTHROPIC_API_KEY = "test-key";
  try {
    const fetchImpl = (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ content: [{ type: "tool_use", input: { action: "update_draft", intent: "stock_add", item_name: "bottles", unit: null } }] }),
      text: async () => "",
    })) as never;
    const res = await understandLiveTurn({ message: "bottles", draft: { type: "new_stock_item", name: null }, draftKind: "stock", history: [], businessContext: "" }, { fetchImpl });
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.turn.itemName, "Bottles");
    const fail = (async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => "" })) as never;
    const bad = await understandLiveTurn({ message: "bottles", draft: null, draftKind: null, history: [], businessContext: "" }, { fetchImpl: fail });
    assert.equal(bad.ok, false);
  } finally {
    process.env.AI_MODE = prev.mode;
    process.env.ANTHROPIC_API_KEY = prev.key;
  }
});


test("CA stock intake: name alone does not confirm; opening stock and rate are asked; value = qty x rate", async () => {
  const { stockDraftStep, openingStockValue } = await import("../src/lib/stock/intake-step");
  const base = { name: "", unit: "pcs", salePrice: null, purchasePrice: null, opening: null, lowStock: null, hsn: "", gstRate: null, sku: "", category: "", aliases: [] };
  assert.equal(stockDraftStep({ ...base }, false), "name");
  assert.equal(stockDraftStep({ ...base, name: "Bottle" }, false), "opening");
  assert.equal(stockDraftStep({ ...base, name: "Bottle", opening: 50 }, false), "rate");
  assert.equal(stockDraftStep({ ...base, name: "Bottle", opening: 50 }, true), "confirm");
  assert.equal(stockDraftStep({ ...base, name: "Bottle", opening: 50, purchasePrice: 20 }, false), "confirm");
  assert.equal(stockDraftStep({ ...base, name: "Pen", opening: 0 }, false), "confirm");
  assert.equal(stockDraftStep({ ...base, name: "Pen", opening: 0, hsnSkipped: true }, false), "confirm");
  assert.equal(openingStockValue(50, 20), 1000);
  assert.equal(openingStockValue(100, 350), 35000);
  assert.equal(openingStockValue(50, null), null);
});


test("multi-turn voucher follow-up keeps party and amount, and maps a bare GST answer to gstRate", async () => {
  const { mergeVoucherTurn } = await import("../src/lib/desk/voucher-merge");
  const draft = { kind: "purchase" as const, party: "Table House", amount: 1200, gstRate: null, asking: "gstRate" as const };
  const none = { voucherKind: null, intent: null, party: null, amount: null, mode: null, date: null, gstRate: null };
  const gst = mergeVoucherTurn(draft, { ...none, gstRate: 5 }, "5");
  assert.equal(gst.gstRate, 5);
  assert.equal(gst.amount, null);
  assert.equal(gst.changed, true);
  // Model put the bare 5 into amount: still read as GST, amount untouched.
  const misplaced = mergeVoucherTurn(draft, { ...none, amount: 5 }, "5");
  assert.equal(misplaced.gstRate, 5);
  assert.equal(misplaced.amount, null);
  // Model returned nothing: bare number while awaiting GST is still the GST rate.
  assert.equal(mergeVoucherTurn(draft, none, "18%").gstRate, 18);
  assert.equal(mergeVoucherTurn(draft, none, "0").gstRate, 0);
  // Party answer merges party only.
  const party = mergeVoucherTurn({ ...draft, party: "", asking: "party" }, { ...none, party: "Table House" }, "table house se kharida hu");
  assert.equal(party.party, "Table House");
  assert.equal(party.amount, null);
  // Nothing understood: not changed, so the caller keeps the draft.
  assert.equal(mergeVoucherTurn({ ...draft, asking: "party" }, none, "hmm").changed, false);
});


test("item sale: 10 Chair at saved Rs 300 is Rs 3,000 taxable, never Rs 10; missing rate asks for the rate", async () => {
  const { priceItemBill, hasMoneyWord } = await import("../src/lib/desk/item-bill");
  const { totals } = await import("../src/lib/desk/nlu");
  const rows = [
    { name: "Chair", aliases: [], unit: "pcs", salePrice: 300, purchasePrice: 300 },
    { name: "Bench", aliases: ["benches"], unit: "pcs", salePrice: 0, purchasePrice: 0 },
  ];
  const base = { kind: "sale", itemName: "chair", qty: 10, unit: null, unitRate: null, amount: null, rows };
  const priced = priceItemBill(base);
  assert.equal(priced.kind, "priced");
  if (priced.kind === "priced") {
    assert.equal(priced.amount, 3000);
    assert.notEqual(priced.amount, 10);
    assert.equal(priced.line.rate, 300);
    assert.equal(priced.line.qty, 10);
    const t = totals({ amount: priced.amount, gstRate: 12, gstIncluded: false });
    assert.equal(t.taxable, 3000);
    assert.equal(t.gst, 360);
    assert.equal(t.total, 3360);
  }
  // Model put the count 10 into amount: still a quantity.
  const misplaced = priceItemBill({ ...base, qty: null, amount: 10 });
  assert.equal(misplaced.kind === "priced" ? misplaced.amount : null, 3000);
  const both = priceItemBill({ ...base, amount: 10 });
  assert.equal(both.kind === "priced" ? both.amount : null, 3000);
  // Rupee total stated by the user is kept as the amount.
  assert.equal(priceItemBill({ ...base, qty: null, amount: 1200, amountIsRupees: hasMoneyWord("1200 rs ka table") }).kind, "none");
  // Explicit unit rate overrides the saved price: 5 x 350 = 1,750.
  const override = priceItemBill({ ...base, qty: 5, unitRate: 350 });
  assert.equal(override.kind === "priced" ? override.amount : null, 1750);
  // GST answer turn: line already on the draft, nothing new about the item.
  const later = priceItemBill({ ...base, itemName: null, qty: null, existingLine: { name: "Chair", qty: 10, unit: "pcs", rate: 300 } });
  assert.equal(later.kind === "priced" ? later.amount : null, 3000);
  // Purchase uses purchase price.
  const purchase = priceItemBill({ ...base, kind: "purchase", qty: 4 });
  assert.equal(purchase.kind === "priced" ? purchase.amount : null, 1200);
  // Item with no saved rate and no rate given: ask, do not bill the count.
  const missing = priceItemBill({ ...base, itemName: "Bench", qty: 3 });
  assert.equal(missing.kind, "need_rate");
  // Not a bill kind.
  assert.equal(priceItemBill({ ...base, kind: "payment" }).kind, "none");
});

test("no silent defaults: missing payment mode is asked (bundled with GST), missing stock unit is asked", async () => {
  const { nextQuestion, emptyEntryDraft } = await import("../src/lib/desk/nlu");
  const { readModeAnswer } = await import("../src/lib/desk/voucher-merge");
  const { stockDraftStep } = await import("../src/lib/stock/intake-step");
  const sale = { ...emptyEntryDraft(), kind: "sale" as const, party: "Table House", amount: 3000, hsn: "9401", hsnConfirmed: true, items: [{ name: "Chair", qty: 10, unit: "pcs", rate: 300, gstRate: null, amount: 3000 }] };
  const both = nextQuestion(sale);
  assert.equal(both?.field, "gstRate");
  assert.match(both!.text, /GST kitna %/);
  assert.match(both!.text, /Cash, Bank/);
  assert.match(both!.text, /Table House ko 10 pcs Chair/);
  // GST answered, mode still missing: ask only the mode.
  const afterGst = nextQuestion({ ...sale, gstRate: 12 });
  assert.equal(afterGst?.field, "mode");
  assert.match(afterGst!.text, /Payment kaise hua/);
  // Mode answered, GST missing: ask only GST.
  assert.equal(nextQuestion({ ...sale, mode: "Credit" })?.field, "gstRate");
  assert.doesNotMatch(nextQuestion({ ...sale, mode: "Credit" })!.text, /Cash, Bank/);
  // Everything given: confirmation.
  assert.equal(nextQuestion({ ...sale, gstRate: 12, mode: "Credit" }), null);
  const purchase = nextQuestion({ ...sale, kind: "purchase", gstRate: 18 });
  assert.equal(purchase?.field, "mode");
  const receipt = nextQuestion({ ...emptyEntryDraft(), kind: "receipt", party: "Ramesh", amount: 5000, gstRate: 0 });
  assert.equal(receipt?.field, "mode");
  assert.match(receipt!.text, /Cash mein aaya ya Bank/);
  const payment = nextQuestion({ ...emptyEntryDraft(), kind: "payment", party: "Ramesh", amount: 2500, gstRate: 0 });
  assert.equal(payment?.field, "mode");
  assert.match(payment!.text, /Cash mein diya ya Bank/);
  assert.equal(nextQuestion({ ...emptyEntryDraft(), kind: "payment", party: "Ramesh", amount: 2500, gstRate: 0, mode: "Cash" }), null);

  assert.deepEqual(readModeAnswer("credit"), { mode: "credit", gstRate: null });
  assert.deepEqual(readModeAnswer("upi"), { mode: "bank", gstRate: null });
  assert.deepEqual(readModeAnswer("cash"), { mode: "cash", gstRate: null });
  assert.deepEqual(readModeAnswer("udhaar"), { mode: "credit", gstRate: null });
  assert.deepEqual(readModeAnswer("12 credit"), { mode: "credit", gstRate: 12 });
  assert.deepEqual(readModeAnswer("18% cash"), { mode: "cash", gstRate: 18 });
  assert.deepEqual(readModeAnswer("12"), { mode: null, gstRate: 12 });
  assert.deepEqual(readModeAnswer("ramesh ko diya"), { mode: null, gstRate: null });

  const item = { name: "Bottle", unit: "", salePrice: null, purchasePrice: null, opening: null, lowStock: null, hsn: "", gstRate: null, sku: "", category: "", aliases: [] };
  assert.equal(stockDraftStep({ ...item }, false), "opening");
  // "50" without a unit: ask the unit, never assume pcs.
  assert.equal(stockDraftStep({ ...item, opening: 50 }, false), "unit");
  assert.equal(stockDraftStep({ ...item, opening: 50, unit: "box" }, false), "rate");
  assert.equal(stockDraftStep({ ...item, opening: 50, unit: "box", purchasePrice: 120 }, false), "confirm");
  assert.equal(stockDraftStep({ ...item, opening: 0 }, false), "unit");
  assert.equal(stockDraftStep({ ...item, opening: 0, unit: "pcs" }, false), "confirm");
  assert.equal(stockDraftStep({ ...item, opening: 50, unit: "box" }, true), "confirm");
  assert.equal(stockDraftStep({ ...item, opening: 0, unit: "pcs", hsn: "3923", hsnConfirmed: true }, false), "confirm");
});
