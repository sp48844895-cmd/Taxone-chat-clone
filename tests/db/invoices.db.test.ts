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

test("a desk invoice with several GST rates posts to the ledger, moves stock and feeds the GST returns", { skip }, async () => {
  process.env.AI_MODE = "mock";
  delete process.env.ANTHROPIC_API_KEY;
  const { prisma, workspace, client } = await freshClient("inv");
  created.push(workspace.id);
  const { createInvoice } = await import("../../src/server/invoices");
  const { ledgerTrialBalance, ledgerPartyBalances, ledgerBalanceSheet } = await import("../../src/server/ledger/reports");
  const { gstr1For, gstr3bFor } = await import("../../src/server/gst-returns");
  const viewer = { userId: "u1", role: "ADMIN" as const };
  await prisma.client.update({ where: { id: client.id }, data: { businessState: "Maharashtra" } });
  const chair = await prisma.stockItem.create({ data: { workspaceId: workspace.id, clientId: client.id, name: "Chair", unit: "pcs", openingStock: 10, purchasePrice: 400 } });
  const base = { clientId: client.id, date: "2026-11-05", mode: "credit" as const };

  // Tax cannot be split without knowing the party's state.
  await assert.rejects(
    () => createInvoice(workspace.id, viewer, "Tester", { ...base, kind: "SALES", party: "Asha Stores", lines: [{ description: "Chair", quantity: 2, rate: 500, gstRate: 18 }] }),
    /party's state/,
  );
  assert.equal(await prisma.voucherDraft.count({ where: { clientId: client.id } }), 0);

  const sale = await createInvoice(workspace.id, viewer, "Tester", {
    ...base,
    kind: "SALES",
    party: "Asha Stores",
    partyState: "Maharashtra",
    roundOff: true,
    lines: [
      { description: "Chair", hsn: "9401", quantity: 2, rate: 499.75, gstRate: 18 },
      { description: "Rice 5kg", hsn: "1006", quantity: 3, rate: 333.33, gstRate: 5 },
    ],
  });
  assert.equal(sale.number, "SAL-0001");
  assert.equal(sale.intraState, true);
  // Taxable 999.50 + 999.99 = 1999.49; tax 179.91 + 50.00 = 229.91; exact 2229.40 -> rounded 2229.00.
  assert.deepEqual([sale.taxable, sale.cgst, sale.sgst, sale.total, sale.roundOff], ["1999.49", "114.95", "114.96", "2229.00", "-0.40"]);

  const tb = await ledgerTrialBalance(client.id);
  assert.equal(tb.differencePaise, 0);
  assert.equal((await ledgerPartyBalances(client.id)).find((row) => row.party === "Asha Stores")?.paise, 222900);
  const moves = await prisma.stockMovement.findMany({ where: { itemId: chair.id } });
  assert.deepEqual(moves.map((move) => [move.type, Number(move.qty)]), [["SALE", -2]], "a sale is stored as a negative movement");
  assert.deepEqual(sale.notInStock, ["Rice 5kg"], "a line that is not a stock item is reported, not silently dropped");

  // The next number follows on; a typed number cannot repeat.
  const second = await createInvoice(workspace.id, viewer, "Tester", { ...base, kind: "SALES", party: "Gujarat Traders", gstin: "24AAPFU0939F1ZV".slice(0, 14) + "V", partyState: "", lines: [{ description: "Chair", hsn: "9401", quantity: 1, rate: 1000, gstRate: 18 }] }).catch((error: Error) => error);
  // The sample GSTIN above has a wrong check digit, so it is refused before anything is saved.
  assert.match(String((second as Error).message), /GSTIN is not valid/);
  const interState = await createInvoice(workspace.id, viewer, "Tester", { ...base, kind: "SALES", party: "Gujarat Traders", partyState: "Gujarat", lines: [{ description: "Chair", hsn: "9401", quantity: 1, rate: 1000, gstRate: 18 }] });
  assert.deepEqual([interState.number, interState.intraState, interState.igst, interState.cgst], ["SAL-0002", false, "180.00", "0.00"]);
  await assert.rejects(() => createInvoice(workspace.id, viewer, "Tester", { ...base, kind: "SALES", party: "X Traders", partyState: "Gujarat", number: "SAL-0002", lines: [{ description: "Chair", quantity: 1, rate: 1, gstRate: 0 }] }), /already used/);

  // A purchase with the supplier's own bill number.
  await createInvoice(workspace.id, viewer, "Tester", { ...base, kind: "PURCHASE", party: "Bharat Supplies", partyState: "Maharashtra", number: "BS/778", lines: [{ description: "Chair", hsn: "9401", quantity: 5, rate: 400, gstRate: 18 }] });
  await assert.rejects(() => createInvoice(workspace.id, viewer, "Tester", { ...base, kind: "PURCHASE", party: "bharat supplies", partyState: "Maharashtra", number: "BS/778", lines: [{ description: "Chair", quantity: 5, rate: 400, gstRate: 18 }] }), /already entered/);
  const sheet = await ledgerBalanceSheet(client.id);
  assert.equal(sheet.differencePaise, 0);
  // Stock: 10 opening - 2 - 1 sold + 5 bought = 12 chairs at Rs 400.
  assert.equal(sheet.closingStockPaise, 12 * 40000, "selling reduces stock value; buying increases it");

  // GST returns for the month come straight from these invoices.
  const gstr1 = await gstr1For(client.id, "2026-11");
  assert.equal(gstr1.totals.invoices, 2);
  assert.equal(gstr1.totals.taxablePaise, 199949 + 100000);
  assert.deepEqual(gstr1.b2cs.map((row) => [row.placeOfSupply, row.gstRate, row.taxablePaise]), [["24", 18, 100000], ["27", 5, 99999], ["27", 18, 99950]]);
  assert.equal(gstr1.hsn.reduce((sum, row) => sum + row.taxablePaise, 0), gstr1.totals.taxablePaise);
  const gstr3b = await gstr3bFor(client.id, "2026-11");
  assert.deepEqual(gstr3b.outward, { taxablePaise: 299949, cgstPaise: 11495, sgstPaise: 11496, igstPaise: 18000 });
  assert.deepEqual(gstr3b.itc, { taxablePaise: 200000, cgstPaise: 18000, sgstPaise: 18000, igstPaise: 0 });
  // CGST credit 18000: clears CGST 11495, then IGST 6505. SGST credit 18000: clears SGST 11496, then IGST 6504. IGST left 4991.
  assert.deepEqual(gstr3b.payable, { cgstPaise: 0, sgstPaise: 0, igstPaise: 4991, totalPaise: 4991 });

  // A locked period refuses the invoice.
  await prisma.workspace.update({ where: { id: workspace.id }, data: { periodLockedBefore: "2026-12-01" } });
  await assert.rejects(() => createInvoice(workspace.id, viewer, "Tester", { ...base, kind: "SALES", party: "Late Co", partyState: "Maharashtra", lines: [{ description: "Chair", quantity: 1, rate: 1, gstRate: 0 }] }), /locked period/);
  // A portal login cannot create invoices at all.
  await assert.rejects(() => createInvoice(workspace.id, { userId: "c", role: "CLIENT", clientId: client.id }, "Client", { ...base, date: "2026-12-05", kind: "SALES", party: "Z", lines: [{ description: "A", quantity: 1, rate: 1, gstRate: 0 }] }), /Only your accountant/);
});
