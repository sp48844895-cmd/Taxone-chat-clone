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

async function company(label: string) {
  process.env.WHATSAPP_MODE = "mock";
  delete process.env.ANTHROPIC_API_KEY;
  const { prisma } = await import("../../src/lib/db");
  const stamp = label + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const digits = () => String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  const ownerPhone = "9198" + digits();
  const staffPhone = "9197" + digits();
  const workspace = await prisma.workspace.create({ data: { name: "Co " + stamp, slug: "c-" + stamp, customerPhone: ownerPhone, businessState: "Maharashtra" } });
  created.push(workspace.id);
  const owner = await prisma.client.create({ data: { workspaceId: workspace.id, name: "Owner", phone: ownerPhone } });
  const staff = await prisma.client.create({ data: { workspaceId: workspace.id, name: "Ravi Staff", phone: staffPhone } });
  const says = async (who: { id: string }, text: string) => {
    const { handleCustomerText } = await import("../../src/server/customer-flow");
    await handleCustomerText(workspace.id, who.id, text, "wamid.test." + Math.random().toString(36).slice(2));
  };
  const lastTo = async (who: { id: string }) =>
    (await prisma.message.findFirst({ where: { clientId: who.id, direction: "OUTBOUND" }, orderBy: { createdAt: "desc" } }))?.body ?? "";
  return { prisma, workspace, owner, staff, says, lastTo };
}

test("a staff entry over the limit waits for the owner and posts only after approval", { skip }, async () => {
  const { prisma, workspace, owner, staff, says, lastTo } = await company("hold");

  await says(staff, "Ramesh Traders se 60000 cash mila");
  await says(staff, "payment");
  await says(staff, "haan");
  const held = await prisma.writeIntent.findFirst({ where: { workspaceId: workspace.id } });
  assert.ok(held, "the entry was parked as a write intent: staff heard: " + (await lastTo(staff)));
  assert.equal(held.status, "PENDING");
  assert.equal(Number(held.amountPaise), 6000000);
  assert.equal(await prisma.voucherDraft.count({ where: { workspaceId: workspace.id } }), 0, "nothing reached the books yet");
  assert.match(await lastTo(staff), /approval ke liye bheji gayi hai \(#\d+\)/);
  const card = await lastTo(owner);
  assert.match(card, /Approval chahiye #/);
  assert.match(card, /limit/);

  // Staff cannot approve, and saying yes again does not create a second request.
  await says(staff, "approve " + held.seq);
  assert.match(await lastTo(staff), /sirf Owner ya Accountant/);
  assert.equal((await prisma.writeIntent.findUnique({ where: { id: held.id } }))?.status, "PENDING");

  // Two approvals at once: exactly one wins, and one voucher is written.
  await Promise.all([says(owner, "intent:approve:" + held.seq), says(owner, "approve " + held.seq)]);
  const done = await prisma.writeIntent.findUnique({ where: { id: held.id }, include: { events: { orderBy: { createdAt: "asc" } } } });
  assert.equal(done?.status, "APPLIED");
  const vouchers = await prisma.voucherDraft.findMany({ where: { workspaceId: workspace.id } });
  assert.equal(vouchers.length, 1, "the entry was written exactly once");
  assert.equal(vouchers[0]?.kind, "RECEIPT");
  assert.equal(Number(vouchers[0]?.amount), 60000);
  assert.equal(done?.voucherId, vouchers[0]?.id);
  assert.deepEqual(done?.events.map((event) => event.event), ["REQUESTED", "NOTIFIED", "APPROVED", "APPLIED"]);

  // Approving again changes nothing.
  await says(owner, "approve " + held.seq);
  assert.match(await lastTo(owner), /pehle hi faisla ho chuka hai/);
  assert.equal(await prisma.voucherDraft.count({ where: { workspaceId: workspace.id } }), 1);
});

test("a rejected entry never reaches the books and the sender is told why", { skip }, async () => {
  const { prisma, workspace, owner, staff, says, lastTo } = await company("reject");
  await says(staff, "Suresh ko 75000 cash diya");
  await says(staff, "payment");
  await says(staff, "haan");
  const held = await prisma.writeIntent.findFirst({ where: { workspaceId: workspace.id } });
  assert.ok(held, "held; staff heard: " + (await lastTo(staff)));
  await says(owner, "reject " + held.seq + " galat party");
  const after = await prisma.writeIntent.findUnique({ where: { id: held.id } });
  assert.equal(after?.status, "REJECTED");
  assert.equal(after?.decisionNote, "galat party");
  assert.equal(await prisma.voucherDraft.count({ where: { workspaceId: workspace.id } }), 0);
  assert.match(await lastTo(staff), /reject hui: galat party/);
  // A rejected entry cannot be approved afterwards.
  await says(owner, "approve " + held.seq);
  assert.equal(await prisma.voucherDraft.count({ where: { workspaceId: workspace.id } }), 0);
});

test("entries under the limit, and the owner's own entries, post straight away", { skip }, async () => {
  const { prisma, workspace, owner, staff, says, lastTo } = await company("pass");
  await says(staff, "Ramesh Traders se 4000 cash mila");
  await says(staff, "payment");
  await says(staff, "haan");
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: staff.id } }), 1, "staff heard: " + (await lastTo(staff)));
  await says(owner, "Mahesh se 90000 cash mila");
  await says(owner, "payment");
  await says(owner, "haan");
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: owner.id } }), 1, "owner heard: " + (await lastTo(owner)));
  assert.equal(await prisma.writeIntent.count({ where: { workspaceId: workspace.id } }), 0);
});

test("the limit is per company, and a likely duplicate by staff is held", { skip }, async () => {
  const { prisma, workspace, staff, says, lastTo } = await company("policy");
  const { savePolicy } = await import("../../src/server/intents");
  await savePolicy(staff.id, { staffLimitPaise: 100000, duplicateGuard: true, duplicateWindowDays: 3, expensePartyGuard: true });
  await says(staff, "Ramesh Traders se 1500 cash mila");
  await says(staff, "payment");
  await says(staff, "haan");
  assert.equal(await prisma.writeIntent.count({ where: { workspaceId: workspace.id, status: "PENDING" } }), 1, "Rs 1,500 is over this company's Rs 1,000 limit: " + (await lastTo(staff)));

  await savePolicy(staff.id, { staffLimitPaise: 0, duplicateGuard: true, duplicateWindowDays: 3, expensePartyGuard: true });
  await says(staff, "Dinesh se 700 cash mila");
  await says(staff, "payment");
  await says(staff, "haan");
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: staff.id } }), 1, "first one posts: " + (await lastTo(staff)));
  await says(staff, "Dinesh se 700 cash mila");
  await says(staff, "payment");
  await says(staff, "haan");
  const dup = await prisma.writeIntent.findFirst({ where: { workspaceId: workspace.id, party: { contains: "Dinesh", mode: "insensitive" } } });
  assert.ok(dup, "the repeat was held: " + (await lastTo(staff)));
  assert.match(JSON.stringify(dup.guards), /POSSIBLE_DUPLICATE/);
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: staff.id } }), 1);
});
