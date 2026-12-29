import test from "node:test";
import assert from "node:assert/strict";

import { cashAndBankFrom } from "../src/lib/accounting/balances";
import { buildReversalEntries } from "../src/lib/accounting/engine";
import { decideEasyTallyRequest } from "../src/lib/security/easy-tally-policy";
import { canAcceptPortalInvite, redactMailBody } from "../src/lib/security/portal-policy";
import { gateWebhook } from "../src/lib/security/webhook-policy";

test("Easy Tally proxy refuses callers without a real session, and portal clients", () => {
  const anonymous = decideEasyTallyRequest(null, ["bills"]);
  assert.equal(anonymous.allowed, false);
  assert.equal(!anonymous.allowed && anonymous.status, 401);
  const client = decideEasyTallyRequest("CLIENT", ["bills"]);
  assert.equal(!client.allowed && client.status, 403);
  assert.deepEqual(decideEasyTallyRequest("STAFF", ["bills", "INV 1"]), { allowed: true, path: "bills/INV%201" });
});

test("Easy Tally proxy never forwards routes that act on the server machine", () => {
  for (const path of [["control-panel", "launch-script"], ["Control-Panel", "backup"], ["backup-folder"], ["backups", "now"], ["backups", "2026-01-01", "restore"], ["check-update"]]) {
    const decision = decideEasyTallyRequest("SUPER_ADMIN", path);
    assert.equal(!decision.allowed && decision.status, 403, path.join("/"));
  }
  for (const path of [["..", "control-panel"], ["bills", ".."], ["a/b"], [""]]) {
    const decision = decideEasyTallyRequest("ADMIN", path);
    assert.equal(!decision.allowed && decision.status, 400, path.join("/"));
  }
});

test("Easy Tally whole-dataset export and import are admin only", () => {
  assert.equal(decideEasyTallyRequest("STAFF", ["export"]).allowed, false);
  assert.equal(decideEasyTallyRequest("STAFF", ["import"]).allowed, false);
  assert.equal(decideEasyTallyRequest("ADMIN", ["export"]).allowed, true);
});

test("a portal invite cannot reset the password of an account the firm does not own", () => {
  const invite = { workspaceId: "attacker-firm", clientId: "client-1" };
  // The takeover: victim is a firm admin or super admin somewhere else.
  assert.equal(canAcceptPortalInvite([{ role: "SUPER_ADMIN", workspaceId: "home", clientId: null }], invite), false);
  assert.equal(canAcceptPortalInvite([{ role: "ADMIN", workspaceId: "attacker-firm", clientId: null }], invite), false);
  // A portal login at another firm, or for another client, is also off limits.
  assert.equal(canAcceptPortalInvite([{ role: "CLIENT", workspaceId: "other-firm", clientId: "client-9" }], invite), false);
  assert.equal(canAcceptPortalInvite([{ role: "CLIENT", workspaceId: "attacker-firm", clientId: "client-2" }], invite), false);
  // The same client resetting their own portal password is fine.
  assert.equal(canAcceptPortalInvite([{ role: "CLIENT", workspaceId: "attacker-firm", clientId: "client-1" }], invite), true);
});

test("one-time links are hidden in the mail log", () => {
  const body = "Set your password within 48 hours:\nhttps://example.test/set-password?token=AbC_dEf-1234567890xyz";
  const shown = redactMailBody(body);
  assert.equal(shown.includes("AbC_dEf"), false);
  assert.equal(shown.endsWith("/set-password?token=[hidden]"), true);
});

test("unsigned webhooks are accepted only in mock mode on a developer machine", () => {
  assert.deepEqual(gateWebhook({ mode: "live", hasAppSecret: true, production: true }), { accept: true, verify: true });
  assert.deepEqual(gateWebhook({ mode: "mock", hasAppSecret: true, production: false }), { accept: true, verify: true });
  assert.deepEqual(gateWebhook({ mode: "mock", hasAppSecret: false, production: false }), { accept: true, verify: false });
  assert.equal(gateWebhook({ mode: "live", hasAppSecret: false, production: true }).accept, false);
  assert.equal(gateWebhook({ mode: "live", hasAppSecret: false, production: false }).accept, false);
  assert.equal(gateWebhook({ mode: "mock", hasAppSecret: false, production: true }).accept, false);
});

test("undoing a receipt returns cash to its earlier balance", () => {
  const entries = [
    { ledger: "Cash", side: "DR" as const, amount: 1000 },
    { ledger: "Ramesh Traders", side: "CR" as const, amount: 1000 },
  ];
  const receipt = { kind: "RECEIPT", amount: "1000.00", accountLedger: "Cash", partyLedger: "Ramesh Traders", ledgerEntries: entries, status: "PUSHED", reversesId: null };
  const opening = { kind: "RECEIPT", amount: "250.00", accountLedger: "Cash", partyLedger: "Opening", ledgerEntries: null, status: "PUSHED", reversesId: null };

  const before = cashAndBankFrom([opening], []);
  assert.equal(cashAndBankFrom([opening, receipt], []).cash, 1250);

  // What undo writes: the original is cancelled and a reversal points back at it.
  const reversal = { kind: "JOURNAL", amount: "1000.00", accountLedger: "Cash", partyLedger: "Ramesh Traders", ledgerEntries: buildReversalEntries(entries).entries, status: "PUSHED", reversesId: "v1" };
  const after = cashAndBankFrom([opening, { ...receipt, status: "CANCELLED" }, reversal], []);
  assert.deepEqual(after, before);
});

test("the bill photo reader reaches the model through the real fetch when none is passed in", async () => {
  const { extractBillFromImage } = await import("../src/server/media-intake");
  const realFetch = globalThis.fetch;
  let called = "";
  globalThis.fetch = (async (url: string | URL | Request) => {
    called = String(url);
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ vendorName: "Sharma Cement Agency", totalAmount: 1180 }) }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const result = await extractBillFromImage(Buffer.from("fake-jpg"), "image/jpeg", { apiKey: "test-key" });
    assert.equal(called, "https://api.anthropic.com/v1/messages");
    assert.equal(result.ok && result.data.vendorName, "Sharma Cement Agency");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("rate limit allows a burst, refuses the rest, and recovers after the window", async () => {
  const { rateLimit, clearRateLimit, sameOrigin, clientAddress } = await import("../src/lib/security/rate-limit");
  const key = "test:" + Math.random();
  const t0 = 1_000_000;
  for (let i = 0; i < 3; i += 1) assert.deepEqual(rateLimit(key, 3, 60_000, t0 + i * 1000), { allowed: true });
  assert.deepEqual(rateLimit(key, 3, 60_000, t0 + 5000), { allowed: false, retryAfterSeconds: 55 });
  // The first hit ages out a minute after it was made.
  assert.deepEqual(rateLimit(key, 3, 60_000, t0 + 60_000), { allowed: true });
  assert.equal(rateLimit(key, 3, 60_000, t0 + 60_500).allowed, false);
  clearRateLimit(key);
  assert.equal(rateLimit(key, 3, 60_000, t0 + 60_600).allowed, true);

  assert.equal(sameOrigin("https://app.example.in", "app.example.in"), true);
  assert.equal(sameOrigin("https://evil.example", "app.example.in"), false);
  assert.equal(sameOrigin("https://app.example.in.evil.example", "app.example.in"), false);
  assert.equal(sameOrigin("null", "app.example.in"), false);
  assert.equal(sameOrigin(null, "app.example.in"), true, "no Origin: a script or server call, not a browser on another site");
  assert.equal(clientAddress(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })), "203.0.113.7");
  assert.equal(clientAddress(new Headers()), "unknown");
});
