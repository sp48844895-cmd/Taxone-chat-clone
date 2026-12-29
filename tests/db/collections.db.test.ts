import test, { after } from "node:test";
import assert from "node:assert/strict";

import { hasTestDb, removeWorkspace } from "./setup";

const skip = hasTestDb ? false : "TEST_DATABASE_URL is not set";
const created: string[] = [];

after(async () => {
  if (!hasTestDb) return;
  for (const id of created) await removeWorkspace(id);
  const { prisma } = await import("../../src/lib/db");
  await prisma.$disconnect();
});

const digits = () => String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
const daysAgo = (n: number) => new Date(Date.now() + 5.5 * 3600_000 - n * 86_400_000).toISOString().slice(0, 10);

test("reminders go only to parties who agreed, only after approval, never twice, and stop on STOP", { skip }, async () => {
  process.env.WHATSAPP_MODE = "mock";
  process.env.AI_MODE = "mock";
  delete process.env.ANTHROPIC_API_KEY;
  const { prisma } = await import("../../src/lib/db");
  const stamp = "coll" + Date.now().toString(36);
  const ownerPhone = "9198" + digits();
  const workspace = await prisma.workspace.create({ data: { name: "Sharma Stores " + stamp, slug: "c-" + stamp, customerPhone: ownerPhone } });
  created.push(workspace.id);
  const owner = await prisma.client.create({ data: { workspaceId: workspace.id, name: "Sharma Stores", phone: ownerPhone } });
  const says = async (text: string) => {
    const { handleCustomerText } = await import("../../src/server/customer-flow");
    await handleCustomerText(workspace.id, owner.id, text, "wamid.t." + Math.random().toString(36).slice(2));
  };
  const last = async () => (await prisma.message.findFirst({ where: { clientId: owner.id, direction: "OUTBOUND" }, orderBy: { createdAt: "desc" } }))?.body ?? "";

  const party = (name: string, extra: { phone?: string; remindersAllowed?: boolean } = {}) => prisma.party.create({ data: { workspaceId: workspace.id, clientId: owner.id, name, phone: extra.phone ?? "", remindersAllowed: extra.remindersAllowed ?? false } });
  const ashaPhone = "9190" + digits();
  const asha = await party("Asha Stores", { phone: ashaPhone, remindersAllowed: true });
  await party("Bharat Traders", { phone: "9191" + digits() });
  const chetan = await party("Chetan & Sons", { phone: "9192" + digits(), remindersAllowed: true });
  const base = { workspaceId: workspace.id, clientId: owner.id, source: "MANUAL" as const, status: "PUSHED" as const, accountLedger: "Sales Accounts" };
  // Asha: two old bills, part paid. Bharat: old bill but never agreed. Chetan: agreed, but the bill is 2 days old.
  await prisma.voucherDraft.create({ data: { ...base, kind: "SALES", voucherDate: daysAgo(70), voucherNumber: "INV-1", partyLedger: "Asha Stores", amount: "5000.00" } });
  await prisma.voucherDraft.create({ data: { ...base, kind: "SALES", voucherDate: daysAgo(20), voucherNumber: "INV-2", partyLedger: "Asha Stores", amount: "3000.00" } });
  await prisma.voucherDraft.create({ data: { ...base, kind: "RECEIPT", voucherDate: daysAgo(10), voucherNumber: "RCT-0001", partyLedger: "Asha Stores", accountLedger: "Cash", amount: "2000.00" } });
  await prisma.voucherDraft.create({ data: { ...base, kind: "SALES", voucherDate: daysAgo(45), voucherNumber: "INV-3", partyLedger: "Bharat Traders", amount: "9000.00" } });
  await prisma.voucherDraft.create({ data: { ...base, kind: "SALES", voucherDate: daysAgo(2), voucherNumber: "INV-4", partyLedger: "Chetan & Sons", amount: "700.00" } });

  const { collectionsOverview, setPartyReminders, handleReminderStop } = await import("../../src/server/collections");
  const overview = await collectionsOverview(owner.id);
  const row = (name: string) => overview.rows.find((r) => r.party === name)!;
  // The receipt settles the oldest bill first: 3,000 of INV-1 is left at 61-90 days, INV-2 in full at 0-30.
  assert.deepEqual([row("Asha Stores").buckets.d61_90, row("Asha Stores").buckets.d0_30, row("Asha Stores").buckets.totalPaise], [300000, 300000, 600000]);
  assert.equal(row("Asha Stores").skip, "");
  assert.match(row("Bharat Traders").skip, /not agreed/);
  assert.match(row("Chetan & Sons").skip, /Not overdue/);
  assert.equal(overview.totals.totalPaise, 600000 + 900000 + 70000);

  await says("reminders");
  const card = await last();
  const seq = Number(card.match(/reminders #(\d+)/)?.[1]);
  assert.ok(seq, card);
  assert.match(card, /1 parties, total ₹6,000/);
  assert.match(card, /Bharat Traders — Has not agreed/);
  assert.match(card, /Abhi kuch nahi bheja/);
  assert.equal(await prisma.reminder.count({ where: { clientId: owner.id, status: "SENT" } }), 0, "listing sends nothing");

  // Two sends at the same moment: one wins.
  await Promise.all([says("send reminders " + seq), says("send reminders " + seq)]);
  const sent = await prisma.reminder.findMany({ where: { clientId: owner.id, status: "SENT" } });
  assert.deepEqual(sent.map((r) => [r.partyName, Number(r.amountPaise), r.phone]), [["Asha Stores", 600000, ashaPhone]]);

  // Asked again the same day: the cooldown holds it back.
  await says("reminders");
  assert.match(await last(), /Asha Stores — Reminded 0 day/);
  assert.equal(await prisma.reminder.count({ where: { clientId: owner.id, status: "SENT" } }), 1);

  // The party replies STOP from their own number: reminders end for them and cannot be switched back on.
  const { routeInbound } = await import("../../src/server/inbound-router");
  await routeInbound({ waMessageId: "wamid.stop." + stamp, from: ashaPhone, profileName: null, timestamp: new Date(), content: { kind: "text", body: "STOP" } } as never);
  const after = await prisma.party.findUnique({ where: { id: asha.id } });
  assert.equal(after?.remindersAllowed, false);
  assert.ok(after?.reminderOptOutAt);
  await assert.rejects(() => setPartyReminders(owner.id, asha.id, true), /replied STOP/);
  assert.match((await collectionsOverview(owner.id)).rows.find((r) => r.party === "Asha Stores")!.skip, /Asked not to be reminded/);
  // A STOP from a number that was never reminded is not ours to handle.
  assert.equal(await handleReminderStop("9199" + digits()), false);

  // A party that pays between the list and the send is skipped at send time.
  await prisma.reminder.deleteMany({ where: { partyId: chetan.id } });
  await prisma.voucherDraft.updateMany({ where: { clientId: owner.id, voucherNumber: "INV-4" }, data: { voucherDate: daysAgo(30) } });
  await says("reminders");
  const seq2 = Number((await last()).match(/reminders #(\d+)/)?.[1]);
  assert.match(await last(), /Chetan & Sons — ₹700/);
  await prisma.voucherDraft.create({ data: { ...base, kind: "RECEIPT", voucherDate: daysAgo(0), voucherNumber: "RCT-0002", partyLedger: "Chetan & Sons", accountLedger: "Cash", amount: "700.00" } });
  await says("send reminders " + seq2);
  assert.match(await last(), /0 bheje, 1 chhode/);
  assert.equal((await prisma.reminder.findFirst({ where: { partyId: chetan.id } }))?.status, "SKIPPED");
});

test("staff cannot send reminders", { skip }, async () => {
  process.env.WHATSAPP_MODE = "mock";
  const { prisma } = await import("../../src/lib/db");
  const stamp = "collstaff" + Date.now().toString(36);
  const workspace = await prisma.workspace.create({ data: { name: "Co " + stamp, slug: "c-" + stamp, customerPhone: "9198" + digits() } });
  created.push(workspace.id);
  const staff = await prisma.client.create({ data: { workspaceId: workspace.id, name: "Ravi", phone: "9197" + digits() } });
  const { handleCustomerText } = await import("../../src/server/customer-flow");
  await handleCustomerText(workspace.id, staff.id, "reminders", "wamid.s." + stamp);
  const reply = (await prisma.message.findFirst({ where: { clientId: staff.id, direction: "OUTBOUND" }, orderBy: { createdAt: "desc" } }))?.body ?? "";
  assert.match(reply, /sirf Owner ya Accountant/);
  assert.equal(await prisma.reminderBatch.count({ where: { workspaceId: workspace.id } }), 0);
});
