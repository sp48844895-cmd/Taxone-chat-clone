import test, { after } from "node:test";
import assert from "node:assert/strict";

import { hasTestDb, removeWorkspace } from "./setup";

const skip = hasTestDb ? false : "TEST_DATABASE_URL is not set";
const created: string[] = [];
const realFetch = globalThis.fetch;

after(async () => {
  globalThis.fetch = realFetch;
  if (!hasTestDb) return;
  for (const id of created) await removeWorkspace(id);
  const { prisma } = await import("../../src/lib/db");
  await prisma.$disconnect();
});

function aiOff() {
  process.env.AI_MODE = "mock";
  delete process.env.ANTHROPIC_API_KEY;
  globalThis.fetch = realFetch;
}

/** Turns the AI on with a stand-in model that answers with the given turn. Returns a call counter. */
function aiOn(turn: Record<string, unknown>) {
  process.env.AI_MODE = "live";
  process.env.ANTHROPIC_API_KEY = "test-key-not-real";
  const calls = { count: 0 };
  globalThis.fetch = (async (url: string | URL | Request) => {
    if (!String(url).includes("api.anthropic.com")) throw new Error("unexpected network call in test: " + String(url));
    calls.count += 1;
    return new Response(
      JSON.stringify({ content: [{ type: "tool_use", name: "understand_turn", input: { action: "chat", intent: null, reply: null, ...turn } }], usage: { input_tokens: 1, output_tokens: 1 } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  return calls;
}

async function company(label: string) {
  process.env.WHATSAPP_MODE = "mock";
  const { prisma } = await import("../../src/lib/db");
  const stamp = label + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const digits = () => String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  const ownerPhone = "9198" + digits();
  const workspace = await prisma.workspace.create({ data: { name: "Co " + stamp, slug: "c-" + stamp, customerPhone: ownerPhone, businessState: "Maharashtra" } });
  created.push(workspace.id);
  const owner = await prisma.client.create({ data: { workspaceId: workspace.id, name: "Owner", phone: ownerPhone, businessState: "Maharashtra" } });
  const staff = await prisma.client.create({ data: { workspaceId: workspace.id, name: "Ravi Staff", phone: "9197" + digits() } });
  const says = async (who: { id: string }, text: string) => {
    const { handleCustomerText } = await import("../../src/server/customer-flow");
    await handleCustomerText(workspace.id, who.id, text, "wamid.test." + Math.random().toString(36).slice(2));
  };
  const lastTo = async (who: { id: string }) =>
    (await prisma.message.findFirst({ where: { clientId: who.id, direction: "OUTBOUND" }, orderBy: { createdAt: "desc" } }))?.body ?? "";
  const seed = async (who: { id: string }) => {
    const base = { workspaceId: workspace.id, clientId: who.id, voucherDate: new Date().toISOString().slice(0, 10), source: "MANUAL" as const, status: "PUSHED" as const };
    await prisma.voucherDraft.create({ data: { ...base, kind: "SALES", voucherNumber: "INV-1", partyLedger: "Asha Stores", accountLedger: "Sales Accounts", amount: "1180.00", taxable: "1000.00", cgst: "90.00", sgst: "90.00" } });
    await prisma.voucherDraft.create({ data: { ...base, kind: "RECEIPT", voucherNumber: "RCT-0001", partyLedger: "Asha Stores", accountLedger: "Cash", amount: "500.00" } });
  };
  return { prisma, workspace, owner, staff, says, lastTo, seed };
}

test("without the AI: financial reports, add party and undo all work from plain commands", { skip }, async () => {
  aiOff();
  const { prisma, owner, says, lastTo, seed } = await company("rules");
  await seed(owner);

  await says(owner, "profit and loss");
  assert.match(await lastTo(owner), /Profit & Loss Summary/);
  assert.match(await lastTo(owner), /Net Sales \(taxable\): Rs 1,000/);
  await says(owner, "balance sheet");
  assert.match(await lastTo(owner), /Total Assets: Rs 1,180/);
  await says(owner, "trial balance");
  assert.match(await lastTo(owner), /Books tally hain/);
  await says(owner, "gst summary");
  assert.match(await lastTo(owner), /GST/);

  await says(owner, "party add Gupta Traders");
  assert.match(await lastTo(owner), /Party — check karein/);
  assert.equal(await prisma.party.count({ where: { clientId: owner.id } }), 0, "a party is not saved before the user says yes");
  await says(owner, "haan");
  assert.equal(await prisma.party.count({ where: { clientId: owner.id, name: { equals: "Gupta Traders", mode: "insensitive" } } }), 1, "bot said: " + (await lastTo(owner)));

  await says(owner, "undo last entry");
  await says(owner, "haan");
  const receipt = await prisma.voucherDraft.findFirst({ where: { clientId: owner.id, voucherNumber: "RCT-0001" } });
  assert.equal(receipt?.status, "CANCELLED", "bot said: " + (await lastTo(owner)));
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: owner.id, reversesId: receipt?.id } }), 1);
});

test("with the AI on: plain commands still go to the rules, without asking the model", { skip }, async () => {
  const { owner, says, lastTo, seed } = await company("plain");
  await seed(owner);
  const calls = aiOn({ action: "chat", reply: "model should not have been asked" });
  await says(owner, "profit and loss");
  assert.match(await lastTo(owner), /Profit & Loss Summary/);
  await says(owner, "balance sheet");
  assert.match(await lastTo(owner), /Total Liabilities & Capital: Rs 1,180/);
  assert.equal(calls.count, 0);
  aiOff();
});

test("with the AI on: natural phrasing reaches the same reports and commands", { skip }, async () => {
  const { prisma, owner, says, lastTo, seed } = await company("natural");
  await seed(owner);

  aiOn({ action: "report", intent: "report", report_kind: "balance_sheet" });
  await says(owner, "bhai mera business kahan khada hai abhi");
  assert.match(await lastTo(owner), /Balance Sheet Summary/);

  aiOn({ action: "report", intent: "report", report_kind: "trial_balance" });
  await says(owner, "sab khate barabar hain na");
  assert.match(await lastTo(owner), /Trial Balance/);

  aiOn({ action: "chat", intent: "party_add", party: "Mehta Agencies" });
  await says(owner, "ek naye supplier ko jodna tha, Mehta Agencies naam hai");
  assert.match(await lastTo(owner), /Party — check karein/);
  assert.equal(await prisma.party.count({ where: { clientId: owner.id } }), 0, "nothing saved before yes");
  await says(owner, "cancel");
  assert.equal(await prisma.party.count({ where: { clientId: owner.id } }), 0, "cancel saves nothing");
  aiOn({ action: "chat", intent: "party_add", party: "Mehta Agencies" });
  await says(owner, "Mehta Agencies ko supplier me jod do");
  await says(owner, "haan");
  assert.equal(await prisma.party.count({ where: { clientId: owner.id, name: { equals: "Mehta Agencies", mode: "insensitive" } } }), 1, "bot said: " + (await lastTo(owner)));

  aiOn({ action: "chat", intent: "undo" });
  await says(owner, "abhi jo aakhri wali daali thi wo galat thi, hata do");
  assert.match(await lastTo(owner), /RCT-0001/, "the bot names the entry it is about to undo and asks first");
  assert.equal((await prisma.voucherDraft.findFirst({ where: { clientId: owner.id, voucherNumber: "RCT-0001" } }))?.status, "PUSHED", "nothing is undone before the user confirms");
  aiOff();
});

test("staff cannot see P&L, balance sheet or trial balance, with or without the AI", { skip }, async () => {
  const { staff, says, lastTo, seed } = await company("rbac");
  await seed(staff);
  aiOff();
  for (const ask of ["profit and loss", "balance sheet", "trial balance"]) {
    await says(staff, ask);
    assert.match(await lastTo(staff), /sirf Owner ya Accountant/, ask);
  }
  aiOn({ action: "report", intent: "report", report_kind: "profit_loss" });
  await says(staff, "kitna kamaya maine is saal");
  assert.match(await lastTo(staff), /sirf Owner ya Accountant/);
  aiOff();
});
