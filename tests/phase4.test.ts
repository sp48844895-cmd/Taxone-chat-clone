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
