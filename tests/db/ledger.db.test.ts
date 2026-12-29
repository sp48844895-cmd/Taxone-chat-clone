import test, { after } from "node:test";
import assert from "node:assert/strict";

import { freshClient, hasTestDb, removeWorkspace } from "./setup";
import { buildDoubleEntry, buildReversalEntries } from "../../src/lib/accounting/engine";

const skip = hasTestDb ? false : "TEST_DATABASE_URL is not set";
const created: string[] = [];

after(async () => {
  if (!hasTestDb) return;
  for (const id of created) await removeWorkspace(id);
  const { prisma } = await import("../../src/lib/db");
  await prisma.$disconnect();
});

async function load() {
  const reports = await import("../../src/server/ledger/reports");
  const post = await import("../../src/server/ledger/post");
  return { ...reports, ...post };
}

async function assertTies(clientId: string, label: string) {
  const { ledgerHealth, ledgerTrialBalance, ledgerBalanceSheet } = await load();
  const health = await ledgerHealth(clientId);
  assert.equal(health.debitPaise, health.creditPaise, label + ": total debits equal total credits");
  const tb = await ledgerTrialBalance(clientId);
  assert.equal(tb.differencePaise, 0, label + ": trial balance ties");
  const bs = await ledgerBalanceSheet(clientId);
  assert.equal(bs.differencePaise, 0, label + ": balance sheet ties");
  assert.equal(bs.totalAssetsPaise, bs.totalLiabilitiesPaise, label + ": assets equal liabilities and capital");
  return { health, tb, bs };
}

test("every voucher type keeps the books tied, and reports agree with each other", { skip }, async () => {
  const { prisma, workspace, client } = await freshClient("types");
  created.push(workspace.id);
  const { ledgerCashAndBank, ledgerPartyBalances, ledgerProfitAndLoss, ledgerStatement, findAccount } = await load();
  const base = { workspaceId: workspace.id, clientId: client.id, voucherDate: "2026-11-05", source: "MANUAL" as const, status: "PUSHED" as const };

  // Stock on hand before any entry: 10 units at Rs 100.
  const item = await prisma.stockItem.create({ data: { workspaceId: workspace.id, clientId: client.id, name: "Widget", openingStock: 10, purchasePrice: 100 } });
  await assertTies(client.id, "opening stock only");

  // Credit sale from header figures only (as a register import would save it).
  const sale = await prisma.voucherDraft.create({
    data: { ...base, kind: "SALES", voucherNumber: "INV-1", partyLedger: "Asha Stores", accountLedger: "Sales Accounts", amount: "1180.00", taxable: "1000.00", cgst: "90.00", sgst: "90.00" },
  });
  await prisma.stockMovement.create({ data: { workspaceId: workspace.id, clientId: client.id, itemId: item.id, type: "SALE", qty: -4, moveDate: "2026-11-05", voucherId: sale.id } });
  await assertTies(client.id, "credit sale");

  // Credit purchase with lines saved by the engine.
  const purchase = buildDoubleEntry({ kind: "PURCHASE", party: "Bharat Supplies", amount: 500, gstRate: 18, mode: "credit", businessState: "Maharashtra", partyState: "Gujarat" });
  await prisma.voucherDraft.create({
    data: { ...base, kind: "PURCHASE", voucherNumber: "P-1", partyLedger: "Bharat Supplies", accountLedger: "Purchase Accounts", amount: "590.00", taxable: "500.00", igst: "90.00", ledgerEntries: purchase.entries },
  });
  await assertTies(client.id, "credit purchase");

  await prisma.voucherDraft.create({ data: { ...base, kind: "RECEIPT", voucherNumber: "RCT-0001", partyLedger: "Asha Stores", accountLedger: "Cash", amount: "700.00" } });
  await assertTies(client.id, "receipt");
  await prisma.voucherDraft.create({ data: { ...base, kind: "PAYMENT", voucherNumber: "PMT-0001", partyLedger: "Bharat Supplies", accountLedger: "Bank", amount: "200.00" } });
  await assertTies(client.id, "payment");
  await prisma.voucherDraft.create({ data: { ...base, kind: "CONTRA", voucherNumber: "CNT-0001", partyLedger: "Bank Account", accountLedger: "Cash", amount: "300.00" } });
  await assertTies(client.id, "contra");
  await prisma.voucherDraft.create({ data: { ...base, kind: "CREDIT_NOTE", voucherNumber: "CN-1", partyLedger: "Asha Stores", accountLedger: "Sales Accounts", amount: "118.00", taxable: "100.00", cgst: "9.00", sgst: "9.00" } });
  await assertTies(client.id, "credit note");
  await prisma.voucherDraft.create({ data: { ...base, kind: "DEBIT_NOTE", voucherNumber: "DN-1", partyLedger: "Bharat Supplies", accountLedger: "Purchase Accounts", amount: "59.00", taxable: "50.00", igst: "9.00" } });
  await assertTies(client.id, "debit note");
  const journal = buildDoubleEntry({ kind: "JOURNAL", lines: [{ ledger: "Depreciation", side: "DR", amount: 40, group: "Indirect Expenses" }, { ledger: "Furniture", side: "CR", amount: 40, group: "Fixed Assets" }] });
  await prisma.voucherDraft.create({ data: { ...base, kind: "JOURNAL", voucherNumber: "JRN-0001", partyLedger: "", accountLedger: "", amount: "40.00", ledgerEntries: journal.entries } });
  await assertTies(client.id, "journal");
  await prisma.moneyEntry.create({ data: { workspaceId: workspace.id, clientId: client.id, type: "EXPENSE", amount: 150, category: "Rent", entryDate: "2026-11-06", mode: "Cash" } });
  await prisma.moneyEntry.create({ data: { workspaceId: workspace.id, clientId: client.id, type: "INCOME", amount: 60, category: "Commission", entryDate: "2026-11-06", mode: "UPI" } });
  const { bs } = await assertTies(client.id, "cash book entries");

  // Cash: +700 receipt, -300 contra, -150 rent. Bank: -200 payment, +300 contra, +60 commission.
  const money = await ledgerCashAndBank(client.id);
  assert.equal(money.cashPaise, 25000);
  assert.equal(money.bankPaise, 16000);
  assert.equal(bs.cashPaise, 25000);
  assert.equal(bs.bankPaise, 16000);

  // Asha: 1180 sale - 700 receipt - 118 credit note = 362 owed to us.
  // Bharat: 590 purchase - 200 payment - 59 debit note = 331 we owe.
  const parties = await ledgerPartyBalances(client.id);
  assert.equal(parties.find((row) => row.party === "Asha Stores")?.paise, 36200);
  assert.equal(parties.find((row) => row.party === "Bharat Supplies")?.paise, -33100);
  assert.equal(bs.receivablesPaise, 36200);
  assert.equal(bs.payablesPaise, 33100);

  // P&L: sales 1000 - 100 return = 900; purchases 500 - 50 = 450; stock 1000 -> 600.
  const pl = await ledgerProfitAndLoss(client.id, { from: "2026-04-01", to: "2027-03-31" });
  assert.equal(pl.salesPaise, 90000);
  assert.equal(pl.purchasesPaise, 45000);
  assert.equal(pl.openingStockPaise, 100000);
  assert.equal(pl.closingStockPaise, 60000);
  assert.equal(pl.grossProfitPaise, 90000 - (100000 + 45000 - 60000));
  // Net: gross 5000 + commission 6000 - rent 15000 - depreciation 4000.
  assert.equal(pl.netProfitPaise, 5000 + 6000 - 15000 - 4000);
  assert.equal(bs.netProfitPaise, pl.netProfitPaise, "balance sheet carries the same profit the P&L reports");

  // A ledger statement runs to the same balance the party list shows.
  const asha = await findAccount(client.id, "asha", true);
  const statement = await ledgerStatement(client.id, asha!.id);
  assert.equal(statement!.lines.length, 3);
  assert.equal(statement!.closingPaise, 36200);
});

test("undo returns cash to its earlier balance and both entries stay on the ledger", { skip }, async () => {
  const { prisma, workspace, client } = await freshClient("undo");
  created.push(workspace.id);
  const { ledgerCashAndBank, findAccount, ledgerStatement } = await load();
  const base = { workspaceId: workspace.id, clientId: client.id, voucherDate: "2026-11-05", source: "WHATSAPP" as const, status: "PUSHED" as const };
  await prisma.voucherDraft.create({ data: { ...base, kind: "RECEIPT", voucherNumber: "RCT-0001", partyLedger: "Opening Party", accountLedger: "Cash", amount: "250.00" } });
  const before = await ledgerCashAndBank(client.id);

  const entry = buildDoubleEntry({ kind: "RECEIPT", party: "Ramesh Traders", amount: 1000, mode: "cash" });
  const receipt = await prisma.voucherDraft.create({ data: { ...base, kind: "RECEIPT", voucherNumber: "RCT-0002", partyLedger: "Ramesh Traders", accountLedger: "Cash", amount: "1000.00", ledgerEntries: entry.entries } });
  assert.equal((await ledgerCashAndBank(client.id)).cashPaise, before.cashPaise + 100000);

  // What undo writes.
  await prisma.$transaction(async (tx) => {
    const reversal = buildReversalEntries(entry.entries);
    await tx.voucherDraft.create({ data: { ...base, kind: "JOURNAL", voucherNumber: "REV-RCT-0002", partyLedger: "Ramesh Traders", accountLedger: "Cash", amount: "1000.00", reversesId: receipt.id, ledgerEntries: reversal.entries } });
    await tx.voucherDraft.update({ where: { id: receipt.id }, data: { status: "CANCELLED" } });
  });
  assert.deepEqual(await ledgerCashAndBank(client.id), before);
  await assertTies(client.id, "after undo");

  const cash = await findAccount(client.id, "Cash");
  const statement = await ledgerStatement(client.id, cash!.id);
  assert.equal(statement!.lines.length, 3, "the receipt and its reversal both remain visible");

  // A voucher cancelled with no reversal simply leaves the books.
  const stray = await prisma.voucherDraft.create({ data: { ...base, kind: "RECEIPT", voucherNumber: "RCT-0003", partyLedger: "Someone", accountLedger: "Cash", amount: "75.00" } });
  assert.equal((await ledgerCashAndBank(client.id)).cashPaise, before.cashPaise + 7500);
  await prisma.voucherDraft.update({ where: { id: stray.id }, data: { status: "CANCELLED" } });
  assert.deepEqual(await ledgerCashAndBank(client.id), before);
});

test("a cash bill with its own receipt voucher counts the cash once", { skip }, async () => {
  const { prisma, workspace, client } = await freshClient("cashbill");
  created.push(workspace.id);
  const { ledgerCashAndBank, ledgerPartyBalances } = await load();
  const base = { workspaceId: workspace.id, clientId: client.id, voucherDate: "2026-11-05", source: "WHATSAPP" as const };
  const entry = buildDoubleEntry({ kind: "SALES", party: "Walk-in", amount: 1000, gstRate: 0, mode: "cash" });
  const bill = await prisma.voucherDraft.create({ data: { ...base, status: "PUSHED", kind: "SALES", voucherNumber: "INV-9", partyLedger: "Walk-in", accountLedger: "Sales Accounts", amount: "1000.00", taxable: "1000.00", ledgerEntries: entry.entries } });
  assert.equal((await ledgerCashAndBank(client.id)).cashPaise, 100000, "a cash sale alone puts the cash in once");

  await prisma.voucherDraft.create({ data: { ...base, status: "DRAFT", kind: "RECEIPT", voucherNumber: "RCT-0001", partyLedger: "Walk-in", accountLedger: "Cash", amount: "1000.00", billId: bill.id } });
  assert.equal((await ledgerCashAndBank(client.id)).cashPaise, 100000, "the receipt against it does not add the cash again");
  assert.equal((await ledgerPartyBalances(client.id)).length, 0, "the party is settled");
  await assertTies(client.id, "cash bill with receipt");
  assert.equal(await prisma.billAllocation.count({ where: { billId: bill.id } }), 1);
});

test("a voucher whose figures disagree is reported, not forced into the books", { skip }, async () => {
  const { prisma, workspace, client } = await freshClient("bad");
  created.push(workspace.id);
  const { ledgerHealth } = await load();
  const base = { workspaceId: workspace.id, clientId: client.id, voucherDate: "2026-11-05", source: "EXCEL" as const, status: "PUSHED" as const };
  await prisma.voucherDraft.create({ data: { ...base, kind: "SALES", voucherNumber: "OK-1", partyLedger: "Good Party", accountLedger: "Sales Accounts", amount: "100.00" } });
  const bad = await prisma.voucherDraft.create({ data: { ...base, kind: "SALES", voucherNumber: "BAD-1", partyLedger: "Odd Party", accountLedger: "Sales Accounts", amount: "1000.00", taxable: "700.00", cgst: "50.00", sgst: "50.00" } });
  const health = await ledgerHealth(client.id);
  assert.equal(health.balanced, true);
  assert.deepEqual(health.unposted.map((row) => row.id), [bad.id]);
  assert.equal(await prisma.entryLine.count({ where: { voucherId: bad.id } }), 0);

  // Invoice rounding under a rupee goes to Round Off and still ties.
  await prisma.voucherDraft.create({ data: { ...base, kind: "SALES", voucherNumber: "RND-1", partyLedger: "Good Party", accountLedger: "Sales Accounts", amount: "118.00", taxable: "99.60", cgst: "8.96", sgst: "8.96" } });
  await assertTies(client.id, "with rounding");
});

test("editing or deleting a voucher is picked up by the next report", { skip }, async () => {
  const { prisma, workspace, client } = await freshClient("edit");
  created.push(workspace.id);
  const { ledgerCashAndBank, ensureLedgerCurrent } = await load();
  const base = { workspaceId: workspace.id, clientId: client.id, voucherDate: "2026-11-05", source: "MANUAL" as const, status: "PUSHED" as const };
  const receipt = await prisma.voucherDraft.create({ data: { ...base, kind: "RECEIPT", voucherNumber: "RCT-0001", partyLedger: "Asha", accountLedger: "Cash", amount: "100.00" } });
  assert.equal((await ledgerCashAndBank(client.id)).cashPaise, 10000);
  assert.deepEqual(await ensureLedgerCurrent(client.id), { vouchers: 0, moneyEntries: 0 }, "nothing is rebuilt when nothing changed");

  await prisma.voucherDraft.update({ where: { id: receipt.id }, data: { amount: "450.00" } });
  assert.equal((await ledgerCashAndBank(client.id)).cashPaise, 45000);
  // A bulk rename, which never touches the ledger code, is still picked up.
  await prisma.voucherDraft.updateMany({ where: { clientId: client.id, partyLedger: "Asha" }, data: { partyLedger: "Asha Stores" } });
  const { ledgerPartyBalances } = await load();
  assert.deepEqual((await ledgerPartyBalances(client.id)).map((row) => row.party), ["Asha Stores"]);

  await prisma.voucherDraft.delete({ where: { id: receipt.id } });
  assert.equal((await ledgerCashAndBank(client.id)).cashPaise, 0);
  await assertTies(client.id, "after delete");
});

test("voucher numbers are never issued twice, even when saved together", { skip }, async () => {
  const { prisma, workspace, client } = await freshClient("series");
  created.push(workspace.id);
  const { nextVoucherNumber } = await load();
  // Numbers used before the series existed are respected.
  await prisma.voucherDraft.create({ data: { workspaceId: workspace.id, clientId: client.id, kind: "RECEIPT", voucherDate: "2026-11-05", voucherNumber: "RCT-0007", partyLedger: "A", accountLedger: "Cash", amount: "1.00" } });
  const numbers = await Promise.all(
    Array.from({ length: 12 }, () => prisma.$transaction((tx) => nextVoucherNumber(tx, client.id, "RECEIPT", "RCT-"))),
  );
  assert.equal(new Set(numbers).size, 12);
  assert.deepEqual([...numbers].sort()[0], "RCT-0008");
  assert.deepEqual([...numbers].sort()[11], "RCT-0019");
});

test("WhatsApp report text comes from the ledger and shows equal sides", { skip }, async () => {
  const { prisma, workspace, client } = await freshClient("text");
  created.push(workspace.id);
  const { generateAccountingReport } = await import("../../src/server/accounting-reports");
  const base = { workspaceId: workspace.id, clientId: client.id, voucherDate: "2026-11-05", source: "MANUAL" as const, status: "PUSHED" as const };
  await prisma.voucherDraft.create({ data: { ...base, kind: "SALES", voucherNumber: "INV-1", partyLedger: "Asha Stores", accountLedger: "Sales Accounts", amount: "1180.00", taxable: "1000.00", cgst: "90.00", sgst: "90.00" } });
  await prisma.voucherDraft.create({ data: { ...base, kind: "RECEIPT", voucherNumber: "RCT-0001", partyLedger: "Asha Stores", accountLedger: "Cash", amount: "500.00" } });
  const now = new Date("2026-11-10T06:00:00Z");
  const sheet = await generateAccountingReport({ clientId: client.id, kind: "balance_sheet", text: "", now });
  assert.match(sheet, /Total Assets: Rs 1,180/);
  assert.match(sheet, /Total Liabilities & Capital: Rs 1,180/);
  assert.doesNotMatch(sheet, /Difference/);
  const trial = await generateAccountingReport({ clientId: client.id, kind: "trial_balance", text: "", now });
  assert.match(trial, /Total Dr: Rs 1,180 \| Total Cr: Rs 1,180/);
  assert.match(await generateAccountingReport({ clientId: client.id, kind: "cash_balance", text: "", now }), /Cash Balance: Rs 500/);
  assert.match(await generateAccountingReport({ clientId: client.id, kind: "receivables", text: "", now }), /Total: Rs 680 \(1 parties\)/);
});

test("cancelling from the desk writes a reversal that cancels tax too, and never erases the entry", { skip }, async () => {
  const { prisma, workspace, client } = await freshClient("deskdelete");
  created.push(workspace.id);
  const { deleteVoucher } = await import("../../src/server/books");
  const { ledgerTrialBalance } = await load();
  const viewer = { userId: "u1", role: "ADMIN" as const };
  const base = { workspaceId: workspace.id, clientId: client.id, voucherDate: "2026-11-05", source: "EXCEL" as const, status: "PUSHED" as const };
  // Saved from a register import: header figures only, no stored lines.
  const sale = await prisma.voucherDraft.create({ data: { ...base, kind: "SALES", voucherNumber: "INV-7", partyLedger: "Asha Stores", accountLedger: "Sales Accounts", amount: "1180.00", taxable: "1000.00", cgst: "90.00", sgst: "90.00" } });
  assert.equal((await ledgerTrialBalance(client.id)).rows.length, 4);

  const result = await deleteVoucher(workspace.id, sale.id, viewer);
  assert.equal(result.reversed, true);
  const after = await prisma.voucherDraft.findMany({ where: { clientId: client.id }, orderBy: { createdAt: "asc" } });
  assert.deepEqual(after.map((v) => [v.voucherNumber, v.status]), [["INV-7", "CANCELLED"], ["REV-INV-7", "PUSHED"]]);
  const tb = await ledgerTrialBalance(client.id);
  assert.equal(tb.rows.length, 0, "party, sales and both tax ledgers are all back to zero");
  assert.equal(await prisma.entryLine.count({ where: { clientId: client.id } }), 8, "the original and the reversal both stay on record");
  await assert.rejects(() => deleteVoucher(workspace.id, sale.id, viewer), /already cancelled/);

  // A draft that never reached the books is simply deleted.
  const pending = await prisma.voucherDraft.create({ data: { ...base, status: "DRAFT", kind: "SALES", voucherNumber: "PEND-1", partyLedger: "Pending party", accountLedger: "Sales Accounts", amount: "0" } });
  assert.deepEqual(await deleteVoucher(workspace.id, pending.id, viewer), { deleted: true, reversed: false });
  assert.equal(await prisma.voucherDraft.count({ where: { id: pending.id } }), 0);

  // A locked period blocks the change.
  const old = await prisma.voucherDraft.create({ data: { ...base, voucherDate: "2026-04-10", kind: "RECEIPT", voucherNumber: "RCT-0001", partyLedger: "Asha Stores", accountLedger: "Cash", amount: "10.00" } });
  await prisma.workspace.update({ where: { id: workspace.id }, data: { periodLockedBefore: "2026-10-01" } });
  await assert.rejects(() => deleteVoucher(workspace.id, old.id, viewer));
  assert.equal((await prisma.voucherDraft.findUnique({ where: { id: old.id } }))?.status, "PUSHED");
});

test("renaming a party keeps its balance on one ledger", { skip }, async () => {
  const { prisma, workspace, client } = await freshClient("rename");
  created.push(workspace.id);
  const { ledgerPartyBalances, renamePartyLedger } = await load();
  const base = { workspaceId: workspace.id, clientId: client.id, voucherDate: "2026-11-05", source: "WHATSAPP" as const, status: "PUSHED" as const };
  const entry = buildDoubleEntry({ kind: "SALES", party: "Asha", amount: 1000, gstRate: 0, mode: "credit" });
  await prisma.voucherDraft.create({ data: { ...base, kind: "SALES", voucherNumber: "INV-1", partyLedger: "Asha", accountLedger: "Sales Accounts", amount: "1000.00", ledgerEntries: entry.entries } });
  await prisma.voucherDraft.create({ data: { ...base, kind: "RECEIPT", voucherNumber: "RCT-0001", partyLedger: "asha", accountLedger: "Cash", amount: "400.00" } });
  assert.deepEqual((await ledgerPartyBalances(client.id)).map((row) => [row.party, row.paise]), [["Asha", 60000]]);

  await prisma.$transaction((tx) => renamePartyLedger(tx, client.id, "Asha", "Asha Stores Pvt Ltd"));
  assert.deepEqual((await ledgerPartyBalances(client.id)).map((row) => [row.party, row.paise]), [["Asha Stores Pvt Ltd", 60000]]);
  assert.equal(await prisma.account.count({ where: { clientId: client.id, nameKey: "asha" } }), 0);
  await assertTies(client.id, "after rename");
});
