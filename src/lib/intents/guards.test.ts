import test from "node:test";
import assert from "node:assert/strict";

import { can, permissionsOf } from "../permissions";
import { canTransition, DEFAULT_POLICY, evaluateGuards, needsApproval, parseApprovalCommand } from "./guards";

const staff = { via: "whatsapp" as const, role: "STAFF" as const };
const accountant = { via: "whatsapp" as const, role: "ACCOUNTANT" as const };
const owner = { via: "whatsapp" as const, role: "OWNER" as const };
const entry = { kind: "RECEIPT", party: "Ramesh Traders", amountPaise: 4_000_00, date: "2026-11-10" };

test("the amount limit holds staff entries and nobody else's", () => {
  const big = evaluateGuards({ entry: { ...entry, amountPaise: 50_000_00 }, policy: DEFAULT_POLICY, recent: [], partyNames: [] });
  assert.deepEqual(big.map((hit) => hit.code), ["OVER_LIMIT"]);
  assert.equal(needsApproval(staff, big), true);
  assert.equal(needsApproval(accountant, big), false);
  assert.equal(needsApproval(owner, big), false);
  assert.equal(needsApproval({ via: "web", role: "STAFF" }, big), false);
  const small = evaluateGuards({ entry, policy: DEFAULT_POLICY, recent: [], partyNames: [] });
  assert.deepEqual(small, []);
  assert.equal(needsApproval(staff, small), false);
  // A limit of zero switches the guard off.
  assert.deepEqual(evaluateGuards({ entry: { ...entry, amountPaise: 9e9 }, policy: { ...DEFAULT_POLICY, staffLimitPaise: 0 }, recent: [], partyNames: [] }), []);
});

test("a likely duplicate is the same party and type with the same amount nearby, or the same number", () => {
  const recent = [{ kind: "RECEIPT", party: "ramesh  traders", amountPaise: 4_000_00, date: "2026-11-08", number: "RCT-0004" }];
  assert.deepEqual(evaluateGuards({ entry, policy: DEFAULT_POLICY, recent, partyNames: [] }).map((hit) => hit.code), ["POSSIBLE_DUPLICATE"]);
  assert.deepEqual(evaluateGuards({ entry: { ...entry, date: "2026-11-20" }, policy: DEFAULT_POLICY, recent, partyNames: [] }), []);
  assert.deepEqual(evaluateGuards({ entry: { ...entry, amountPaise: 4_100_00 }, policy: DEFAULT_POLICY, recent, partyNames: [] }), []);
  assert.deepEqual(evaluateGuards({ entry: { ...entry, kind: "PAYMENT" }, policy: DEFAULT_POLICY, recent, partyNames: [] }), []);
  const sameNumber = evaluateGuards({ entry: { ...entry, amountPaise: 1, date: "2026-03-01", invoiceNo: "rct-0004" }, policy: DEFAULT_POLICY, recent, partyNames: [] });
  assert.deepEqual(sameNumber.map((hit) => hit.code), ["POSSIBLE_DUPLICATE"]);
  assert.deepEqual(evaluateGuards({ entry, policy: { ...DEFAULT_POLICY, duplicateGuard: false }, recent, partyNames: [] }), []);
  assert.equal(needsApproval(staff, evaluateGuards({ entry, policy: DEFAULT_POLICY, recent, partyNames: [] })), true);
});

test("an expense booked under a party's name is flagged", () => {
  const hits = evaluateGuards({ entry: { kind: "EXPENSE", party: "sharma transport", amountPaise: 500_00, date: "2026-11-10" }, policy: DEFAULT_POLICY, recent: [], partyNames: ["Sharma Transport", "Asha"] });
  assert.deepEqual(hits.map((hit) => hit.code), ["EXPENSE_IS_PARTY"]);
  assert.equal(needsApproval(staff, hits), true);
  assert.equal(needsApproval(owner, hits), false);
  assert.deepEqual(evaluateGuards({ entry: { kind: "PAYMENT", party: "Sharma Transport", amountPaise: 500_00, date: "2026-11-10" }, policy: DEFAULT_POLICY, recent: [], partyNames: ["Sharma Transport"] }), []);
});

test("intent states only move forward along allowed paths", () => {
  assert.equal(canTransition("PENDING", "APPROVED"), true);
  assert.equal(canTransition("PENDING", "APPLIED"), false);
  assert.equal(canTransition("APPROVED", "APPLIED"), true);
  assert.equal(canTransition("REJECTED", "APPROVED"), false);
  assert.equal(canTransition("APPLIED", "APPROVED"), false);
  assert.equal(canTransition("FAILED", "APPROVED"), true);
  assert.equal(canTransition("CLAIMED", "SUBMITTED"), true);
});

test("approval commands and buttons are read; ordinary sentences are not", () => {
  assert.deepEqual(parseApprovalCommand("approve 42"), { action: "approve", seq: 42, note: "" });
  assert.deepEqual(parseApprovalCommand("Reject #7 galat party hai"), { action: "reject", seq: 7, note: "galat party hai" });
  assert.deepEqual(parseApprovalCommand("intent:approve:15"), { action: "approve", seq: 15, note: "" });
  assert.deepEqual(parseApprovalCommand("manzoor 3"), { action: "approve", seq: 3, note: "" });
  assert.deepEqual(parseApprovalCommand("pending approvals"), { action: "list" });
  assert.equal(parseApprovalCommand("approve kar do"), null);
  assert.equal(parseApprovalCommand("Ramesh ne 42 approve kiya"), null);
  assert.equal(parseApprovalCommand("reject"), null);
});

test("web and WhatsApp roles answer from one permission list", () => {
  assert.equal(can({ via: "whatsapp", role: "OWNER" }, "entry.approve"), true);
  assert.equal(can({ via: "whatsapp", role: "ACCOUNTANT" }, "entry.approve"), true);
  assert.equal(can({ via: "whatsapp", role: "ACCOUNTANT" }, "settings.kill_switch"), false);
  assert.equal(can({ via: "whatsapp", role: "STAFF" }, "entry.approve"), false);
  assert.equal(can({ via: "whatsapp", role: "STAFF" }, "reports.financial"), false);
  assert.equal(can({ via: "web", role: "ADMIN" }, "settings.guards"), true);
  assert.equal(can({ via: "web", role: "STAFF" }, "entry.approve"), true);
  assert.equal(can({ via: "web", role: "STAFF" }, "team.manage"), false);
  assert.deepEqual(permissionsOf({ via: "web", role: "CLIENT" }), ["books.read", "stock.read"]);
});

test("add-party phrasing with 'karo' does not leak into the party name", async () => {
  const { parsePartyCommand } = await import("../desk/customer-commands");
  assert.equal(parsePartyCommand("Supplier add karo Mohan Stores")?.name, "Mohan Stores");
  assert.equal(parsePartyCommand("customer jod do Asha Stores")?.name, "Asha Stores");
  assert.equal(parsePartyCommand("party banao Ravi Kirana")?.name, "Ravi Kirana");
  assert.equal(parsePartyCommand("party add Gupta Traders")?.name, "Gupta Traders");
  const withGstin = parsePartyCommand("Supplier add karo Uday Fabrics, GST 27AAPFU0939F1ZV");
  assert.equal(withGstin?.gstin, "27AAPFU0939F1ZV");
  assert.equal(parsePartyCommand("Ramesh se 5000 cash mila"), null);
});

test("team invite and join commands are read exactly", async () => {
  const { parseInviteCommand, parseJoinCommand } = await import("./team-commands");
  assert.deepEqual(parseInviteCommand("invite staff"), { role: "STAFF" });
  assert.deepEqual(parseInviteCommand("Accountant jodo"), { role: "ACCOUNTANT" });
  assert.equal(parseInviteCommand("staff ko 500 diya"), null);
  assert.equal(parseJoinCommand("join 48213907"), "48213907");
  assert.equal(parseJoinCommand("join 1234"), null);
  assert.equal(parseJoinCommand("please join 48213907 now"), null);
});

test("AI cost becomes credits: any cost uses at least one, no cost uses none", async () => {
  const { creditsForCost, creditValueInr } = await import("../credits/meter");
  assert.equal(creditsForCost(0), 0);
  assert.equal(creditsForCost(-1), 0);
  assert.equal(creditsForCost(0.001), 1);
  assert.equal(creditsForCost(0.1), 1);
  assert.equal(creditsForCost(0.11), 2);
  assert.equal(creditsForCost(2.5), 25);
  assert.equal(creditsForCost(1, 0.25), 4);
  assert.equal(creditValueInr({ CREDIT_VALUE_INR: "0.5" }), 0.5);
  assert.equal(creditValueInr({ CREDIT_VALUE_INR: "abc" }), 0.1);
});
