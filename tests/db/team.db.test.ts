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

async function company(label: string) {
  process.env.WHATSAPP_MODE = "mock";
  process.env.AI_MODE = "mock";
  delete process.env.ANTHROPIC_API_KEY;
  const { prisma } = await import("../../src/lib/db");
  const stamp = label + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const ownerPhone = "9198" + digits();
  const workspace = await prisma.workspace.create({ data: { name: "Sharma Stores " + stamp, slug: "c-" + stamp, customerPhone: ownerPhone, businessState: "Maharashtra" } });
  created.push(workspace.id);
  const owner = await prisma.client.create({ data: { workspaceId: workspace.id, name: "Sharma Stores", phone: ownerPhone, businessState: "Maharashtra" } });
  const says = async (who: { id: string }, text: string) => {
    const { handleCustomerText } = await import("../../src/server/customer-flow");
    await handleCustomerText(workspace.id, who.id, text, "wamid.test." + Math.random().toString(36).slice(2));
  };
  const lastTo = async (who: { id: string }) =>
    (await prisma.message.findFirst({ where: { clientId: who.id, direction: "OUTBOUND" }, orderBy: { createdAt: "desc" } }))?.body ?? "";
  const inbound = async (phone: string, body: string) => {
    const { routeInbound } = await import("../../src/server/inbound-router");
    await routeInbound({ waMessageId: "wamid.in." + Math.random().toString(36).slice(2), from: phone, profileName: "Ravi", timestamp: new Date(), content: { kind: "text", body } } as never);
  };
  return { prisma, workspace, owner, says, lastTo, inbound };
}

test("a staff number joins with a code and then writes to the company's books, with its own drafts", { skip }, async () => {
  const { prisma, workspace, owner, says, lastTo, inbound } = await company("join");
  await says(owner, "invite staff");
  const code = (await lastTo(owner)).match(/join (\d{8})/)?.[1];
  assert.ok(code, "the owner was given a code: " + (await lastTo(owner)));

  const staffPhone = "9197" + digits();
  await inbound(staffPhone, "join " + code);
  const staff = await prisma.client.findUnique({ where: { workspaceId_phone: { workspaceId: workspace.id, phone: staffPhone } } });
  assert.ok(staff, "the staff number has a thread");
  assert.equal(staff.booksClientId, owner.id, "the thread points at the company's books");
  assert.equal((await prisma.whatsAppMember.findUnique({ where: { workspaceId_phone: { workspaceId: workspace.id, phone: staffPhone } } }))?.role, "STAFF");
  assert.match(await lastTo(staff), /team me jud gaye/);

  // The code works once.
  const other = "9196" + digits();
  await inbound(other, "join " + code);
  assert.equal(await prisma.whatsAppMember.count({ where: { workspaceId: workspace.id, phone: other } }), 0);

  // Owner and staff each have a draft open at the same time; neither sees the other's.
  await says(owner, "Mahesh se 900 cash mila");
  await says(owner, "payment");
  await says(staff, "Ramesh Traders se 4000 cash mila");
  await says(staff, "payment");
  assert.match(await lastTo(staff), /Ramesh Traders/);
  assert.equal(await prisma.intake.count({ where: { clientId: staff.id, status: "CONFIRM" } }), 1);
  assert.equal(await prisma.intake.count({ where: { clientId: owner.id, status: "CONFIRM" } }), 1);

  await says(staff, "haan");
  const inBooks = await prisma.voucherDraft.findMany({ where: { clientId: owner.id } });
  assert.deepEqual(inBooks.map((v) => [v.partyLedger, Number(v.amount)]), [["Ramesh Traders", 4000]], "staff said yes: only the staff entry is saved, into the company's books. Bot: " + (await lastTo(staff)));
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: staff.id } }), 0, "nothing is written under the staff thread");
  assert.match(await lastTo(staff), /Receipt save ho gaya/);
  assert.equal(await prisma.intake.count({ where: { clientId: owner.id, status: "CONFIRM" } }), 1, "the owner's draft is still waiting for the owner");

  await says(owner, "haan");
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: owner.id } }), 2);

  // Staff sees the company's data, within their role.
  await says(staff, "cash balance");
  assert.match(await lastTo(staff), /Cash Balance: Rs 4,900/);
  await says(staff, "balance sheet");
  assert.match(await lastTo(staff), /sirf Owner ya Accountant/);
});

test("a staff entry over the limit is approved by the owner and lands in the company's books", { skip }, async () => {
  const { prisma, workspace, owner, says, lastTo, inbound } = await company("joinhold");
  await says(owner, "invite staff");
  const code = (await lastTo(owner)).match(/join (\d{8})/)?.[1];
  const staffPhone = "9197" + digits();
  await inbound(staffPhone, "join " + code);
  const staff = (await prisma.client.findUnique({ where: { workspaceId_phone: { workspaceId: workspace.id, phone: staffPhone } } }))!;

  await says(staff, "Ramesh Traders se 80000 cash mila");
  await says(staff, "payment");
  await says(staff, "haan");
  const held = await prisma.writeIntent.findFirst({ where: { workspaceId: workspace.id } });
  assert.ok(held, "held: " + (await lastTo(staff)));
  assert.equal(held.clientId, owner.id, "the request is against the company's books");
  assert.equal(held.requestedByName, staff.name);
  assert.match(await lastTo(owner), /Approval chahiye/);

  await says(owner, "approve " + held.seq);
  assert.equal((await prisma.writeIntent.findUnique({ where: { id: held.id } }))?.status, "APPLIED", "owner heard: " + (await lastTo(owner)));
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: owner.id } }), 1);
  assert.match(await lastTo(staff), /approve kar di|save ho gaya/);
});

test("only the owner can invite, wrong codes do nothing, and existing books are never merged", { skip }, async () => {
  const { prisma, workspace, owner, says, lastTo, inbound } = await company("guard");
  const { ensureMemberThread } = await import("../../src/server/conversation");
  const { upsertWhatsAppRole } = await import("../../src/server/rbac");

  const stranger = "9195" + digits();
  await inbound(stranger, "join 12345678");
  assert.equal(await prisma.whatsAppMember.count({ where: { workspaceId: workspace.id } }), 0);

  // A number that already keeps its own books in this workspace stays separate.
  const separatePhone = "9194" + digits();
  const separate = await prisma.client.create({ data: { workspaceId: workspace.id, name: "Old Client", phone: separatePhone } });
  await prisma.voucherDraft.create({ data: { workspaceId: workspace.id, clientId: separate.id, kind: "RECEIPT", voucherDate: "2026-11-01", voucherNumber: "RCT-0001", partyLedger: "X", accountLedger: "Cash", amount: "10.00" } });
  await upsertWhatsAppRole(workspace.id, separatePhone, "STAFF");
  const result = await ensureMemberThread(workspace.id, separatePhone);
  assert.equal(result?.booksClientId, null, "a thread with entries of its own is not pointed elsewhere");

  // Staff cannot hand out codes.
  await says(separate, "invite staff");
  assert.match(await lastTo(separate), /sirf Owner/);
  assert.equal(await prisma.linkCode.count({ where: { workspaceId: workspace.id } }), 0);
  void owner;
});
