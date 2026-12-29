import test, { after } from "node:test";
import assert from "node:assert/strict";

import { freshClient, hasTestDb, removeWorkspace } from "./setup";
import { buildDoubleEntry } from "../../src/lib/accounting/engine";

/** The real connector code and the mock Tally it is tested against (ES modules, loaded as such). */
async function connector() {
  const load = new Function("path", "return import(path)") as (path: string) => Promise<Record<string, unknown>>;
  const root = new URL("../../connector/", "file://" + __filename).href;
  const index = await load(root + "index.mjs");
  const mock = await load(root + "mock-tally.mjs");
  return {
    runJob: index.runJob as (tallyUrl: string, job: unknown, context?: unknown) => Promise<unknown>,
    startMockTally: mock.startMockTally as (port: number) => Promise<{ server: { close: () => void }; url: string; books: { vouchers: unknown[]; companies: Map<string, Map<string, { name: string; parent: string }>> } }>,
  };
}

const skip = hasTestDb ? false : "TEST_DATABASE_URL is not set";
const created: string[] = [];
const servers: { close: () => void }[] = [];

after(async () => {
  for (const server of servers) server.close();
  if (!hasTestDb) return;
  for (const id of created) await removeWorkspace(id);
  const { prisma } = await import("../../src/lib/db");
  await prisma.$disconnect();
});

type MockVoucher = { number: string; typeName?: string; type?: string; entries?: { ledger: string; amount: number }[] } & Record<string, unknown>;

/** Runs the connector once against the mock Tally: claim a job, do it, report back. */
async function connectorTick(workspaceId: string, tallyUrl: string): Promise<string | null> {
  const { claimNextJob, completeJob } = await import("../../src/server/tally");
  const job = await claimNextJob(workspaceId);
  if (!job) return null;
  try {
    const { importSchema, importTallyBatch } = await import("../../src/server/tally-pull");
    // What the connector posts to /api/connector/import during a pull.
    const send = async (kind: string, body: Record<string, unknown>) => {
      await importTallyBatch(workspaceId, importSchema.parse({ jobId: job.id, kind, ...body }));
    };
    const result = await (await connector()).runJob(tallyUrl, job, { send });
    await completeJob(workspaceId, job.id, { ok: true, result });
  } catch (error) {
    await completeJob(workspaceId, job.id, { ok: false, error: error instanceof Error ? error.message : "failed" });
  }
  return job.type;
}

test("entries saved for a Tally-linked company reach Tally with the same lines, once", { skip }, async () => {
  process.env.WHATSAPP_MODE = "mock";
  const { prisma, workspace, client } = await freshClient("tally");
  created.push(workspace.id);
  const tally = await (await connector()).startMockTally(0);
  servers.push(tally.server);
  const company = "Sharma & Associates Books";

  // An entry made before linking must never be pushed.
  const base = { workspaceId: workspace.id, clientId: client.id, voucherDate: "2026-11-05", source: "WHATSAPP" as const, status: "PUSHED" as const };
  const old = await prisma.voucherDraft.create({ data: { ...base, kind: "RECEIPT", voucherNumber: "RCT-0001", partyLedger: "Old Party", accountLedger: "Cash", amount: "10.00" } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await prisma.tallyLink.create({ data: { workspaceId: workspace.id, clientId: client.id, companyName: company } });
  await new Promise((resolve) => setTimeout(resolve, 20));

  const sale = buildDoubleEntry({ kind: "SALES", party: "Asha Stores", amount: 1000, gstRate: 18, mode: "credit", businessState: "Maharashtra", partyState: "Maharashtra" });
  const saleVoucher = await prisma.voucherDraft.create({
    data: { ...base, kind: "SALES", voucherNumber: "SAL-0001", partyLedger: "Asha Stores", accountLedger: "Sales Accounts", amount: "1180.00", taxable: "1000.00", cgst: "90.00", sgst: "90.00", ledgerEntries: sale.entries },
  });
  const note = await prisma.voucherDraft.create({
    data: { ...base, kind: "CREDIT_NOTE", voucherNumber: "CN-0001", partyLedger: "Asha Stores", accountLedger: "Sales Accounts", amount: "118.00", taxable: "100.00", cgst: "9.00", sgst: "9.00" },
  });
  const journal = buildDoubleEntry({ kind: "JOURNAL", lines: [{ ledger: "Depreciation", side: "DR", amount: 40, group: "Indirect Expenses" }, { ledger: "Furniture", side: "CR", amount: 40, group: "Fixed Assets" }] });
  const journalVoucher = await prisma.voucherDraft.create({ data: { ...base, kind: "JOURNAL", voucherNumber: "JRN-0001", partyLedger: "", accountLedger: "", amount: "40.00", ledgerEntries: journal.entries } });

  const before = tally.books.vouchers.length;
  const ran: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const type = await connectorTick(workspace.id, tally.url);
    if (!type) break;
    ran.push(type);
  }
  assert.ok(ran.includes("PUSH_VOUCHERS"), "jobs run: " + ran.join(", "));
  // The same run also pulled Tally's own books into the mirror tables.
  assert.ok(ran.includes("PULL_BOOKS"), "jobs run: " + ran.join(", "));
  assert.ok((await prisma.tallyLedger.count({ where: { workspaceId: workspace.id, companyName: company } })) > 0, "Tally's ledgers were mirrored");

  const pushed = (tally.books.vouchers as MockVoucher[]).slice(before);
  assert.deepEqual(pushed.map((voucher) => voucher.number).sort(), ["CN-0001", "JRN-0001", "SAL-0001"], "the three new entries arrived; the one made before linking did not");
  const ledgers = tally.books.companies.get(company)!;
  for (const name of ["asha stores", "sales accounts", "output cgst", "output sgst", "sales return", "depreciation", "furniture"]) {
    assert.ok(ledgers.has(name), "ledger created in Tally: " + name);
  }
  assert.equal(ledgers.get("asha stores")?.parent, "Sundry Debtors");
  assert.equal(ledgers.get("output cgst")?.parent, "Duties & Taxes");
  assert.equal(ledgers.get("furniture")?.parent, "Fixed Assets");

  for (const voucher of [saleVoucher, note, journalVoucher]) {
    const row = await prisma.voucherDraft.findUnique({ where: { id: voucher.id } });
    assert.equal(row?.status, "PUSHED");
    assert.ok(row?.tallyVoucherId, voucher.voucherNumber + " is marked as in Tally");
  }
  assert.equal((await prisma.voucherDraft.findUnique({ where: { id: old.id } }))?.tallyVoucherId, null);

  // Nothing is left to send, and polling again does not post anything twice.
  await connectorTick(workspace.id, tally.url);
  await connectorTick(workspace.id, tally.url);
  assert.equal((tally.books.vouchers as MockVoucher[]).slice(before).length, 3);

  // Our own books are unchanged by the push and still tie.
  const { ledgerHealth } = await import("../../src/server/ledger/reports");
  assert.equal((await ledgerHealth(client.id)).balanced, true);
});

test("a company in review mode is not pushed automatically", { skip }, async () => {
  const { prisma, workspace, client } = await freshClient("tallyreview");
  created.push(workspace.id);
  const tally = await (await connector()).startMockTally(0);
  servers.push(tally.server);
  await prisma.client.update({ where: { id: client.id }, data: { tallyMode: "REVIEW" } });
  await prisma.tallyLink.create({ data: { workspaceId: workspace.id, clientId: client.id, companyName: "Oasis Foods Books" } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await prisma.voucherDraft.create({ data: { workspaceId: workspace.id, clientId: client.id, voucherDate: "2026-11-05", source: "WHATSAPP", status: "PUSHED", kind: "RECEIPT", voucherNumber: "RCT-0001", partyLedger: "A", accountLedger: "Cash", amount: "10.00" } });
  const before = tally.books.vouchers.length;
  await connectorTick(workspace.id, tally.url);
  assert.equal(tally.books.vouchers.length, before);
});
