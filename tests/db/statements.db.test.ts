import test, { after } from "node:test";
import assert from "node:assert/strict";

import { freshClient, hasTestDb, removeWorkspace } from "./setup";

const skip = hasTestDb ? false : "TEST_DATABASE_URL is not set";
const created: string[] = [];

after(async () => {
  if (!hasTestDb) return;
  for (const id of created) await removeWorkspace(id);
  const { prisma } = await import("../../src/lib/db");
  await prisma.$disconnect();
});

const CSV = [
  "Date,Narration,Withdrawal Amt.,Deposit Amt.,Closing Balance",
  "05/11/2026,NEFT ASHA STORES,,5000.00,5000.00",
  "06/11/2026,UPI SWIGGY,450.00,,4550.00",
  "07/11/2026,NEFT BHARAT SUPPLIES,2000.00,,2550.00",
].join("\n");

test("statement lines already in the books are matched, not posted again", { skip }, async () => {
  process.env.WHATSAPP_MODE = "mock";
  const { prisma, workspace, client } = await freshClient("stmt");
  created.push(workspace.id);
  const { importUploadedStatement, pushBankTransactions } = await import("../../src/server/statements");
  const { ledgerCashAndBank } = await import("../../src/server/ledger/reports");
  const viewer = { userId: "u1", role: "ADMIN" as const };
  // Posting waits for a person in this test, so the matching is what is observed.
  await prisma.client.update({ where: { id: client.id }, data: { tallyMode: "REVIEW" } });

  // Recorded earlier on WhatsApp: Rs 5,000 received in the bank two days before the statement line.
  const base = { workspaceId: workspace.id, clientId: client.id, source: "WHATSAPP" as const, status: "PUSHED" as const };
  const receipt = await prisma.voucherDraft.create({ data: { ...base, voucherDate: "2026-11-03", kind: "RECEIPT", voucherNumber: "RCT-0001", partyLedger: "Asha Stores", accountLedger: "HDFC Bank", amount: "5000.00" } });
  assert.equal((await ledgerCashAndBank(client.id)).bankPaise, 500000);

  const statementId = await importUploadedStatement(workspace.id, client.id, { filename: "hdfc-nov.csv", mime: "text/csv", bytes: Buffer.from(CSV) }, viewer);
  const lines = await prisma.bankTransaction.findMany({ where: { statementId }, orderBy: { postedOn: "asc" } });
  assert.deepEqual(lines.map((l) => l.status), ["MATCHED", "PENDING", "PENDING"]);
  assert.equal(lines[0]?.voucherDraftId, receipt.id);
  assert.match(lines[0]?.suggestionNote ?? "", /Already in the books as RCT-0001/);

  // Posting "everything" skips the matched line; the bank balance counts the Rs 5,000 once.
  await pushBankTransactions(workspace.id, client.id, lines.map((l) => l.id), "HDFC Bank", viewer);
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: client.id } }), 3);
  assert.equal((await ledgerCashAndBank(client.id)).bankPaise, 500000 - 45000 - 200000);

  // The same statement uploaded again finds every line already in the books.
  const again = await importUploadedStatement(workspace.id, client.id, { filename: "hdfc-nov.csv", mime: "text/csv", bytes: Buffer.from(CSV) }, viewer);
  assert.deepEqual((await prisma.bankTransaction.findMany({ where: { statementId: again } })).map((l) => l.status), ["MATCHED", "MATCHED", "MATCHED"]);
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: client.id } }), 3);
});

test("a statement sent on WhatsApp is never posted by itself, even in auto mode", { skip }, async () => {
  process.env.WHATSAPP_MODE = "mock";
  const { prisma, workspace, client } = await freshClient("stmtwa");
  created.push(workspace.id);
  const { putMockMedia } = await import("../../src/lib/whatsapp/media");
  const { recordWhatsappStatement } = await import("../../src/server/statements");
  await prisma.client.update({ where: { id: client.id }, data: { tallyMode: "AUTO", tallyConfidence: 0 } });
  const message = await prisma.message.create({ data: { workspaceId: workspace.id, clientId: client.id, direction: "INBOUND", type: "DOCUMENT", body: "", status: "RECEIVED" } });
  putMockMedia("media.test.stmt", { bytes: Buffer.from(CSV), mime: "text/csv" });
  const summary = await recordWhatsappStatement(workspace.id, client.id, message.id, "hdfc-statement.csv", "media.test.stmt");
  assert.deepEqual(summary && [summary.lines, summary.matched, summary.toReview], [3, 0, 3]);
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: client.id } }), 0, "nothing reached the books");
  // A file that cannot be downloaded imports nothing and invents nothing.
  const other = await prisma.message.create({ data: { workspaceId: workspace.id, clientId: client.id, direction: "INBOUND", type: "DOCUMENT", body: "", status: "RECEIVED" } });
  assert.equal(await recordWhatsappStatement(workspace.id, client.id, other.id, "sbi-statement.pdf", "media.missing"), null);
  assert.equal(await prisma.bankStatement.count({ where: { clientId: client.id } }), 1);
});
