import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { buildInvoiceEntry } from "@/lib/accounting/engine";
import { placeOfSupply, validatePartyGstin } from "@/lib/accounting/states";
import { clientScope, type Viewer } from "@/server/access";
import { recordAuditLog } from "@/server/accounting-reports";
import { ChatError } from "@/server/errors";
import { nextVoucherNumber } from "@/server/ledger/post";
import { checkWorkspaceWriteGuard } from "@/server/phase3-trust";
import { applyVoucherStock } from "@/server/stock";

export type InvoiceLineInput = { description: string; hsn?: string; quantity: number; unit?: string; rate: number; gstRate: number };

export type InvoiceInput = {
  clientId: string;
  kind: "SALES" | "PURCHASE";
  party: string;
  gstin?: string;
  /** State name or code, needed when the party has no GSTIN and tax is charged. */
  partyState?: string;
  date: string;
  /** Leave empty for the next number in the series. A supplier's bill number goes here for a purchase. */
  number?: string;
  mode: "cash" | "bank" | "credit";
  bankName?: string;
  narration?: string;
  roundOff?: boolean;
  lines: InvoiceLineInput[];
};

const fixed = (paise: number) => (paise / 100).toFixed(2);

/**
 * Saves a sale or purchase invoice from the desk.
 *
 * The invoice is posted to the ledger through the same engine the WhatsApp
 * flow uses, with tax worked out per rate, an optional round-off, a number
 * from the series, and stock moved for lines that name a stock item.
 */
export async function createInvoice(workspaceId: string, viewer: Viewer, actor: string, input: InvoiceInput) {
  if (viewer.role === "CLIENT") throw new ChatError("Only your accountant can create invoices.", 403);
  const client = await prisma.client.findFirst({ where: { id: input.clientId, ...clientScope(workspaceId, viewer) } });
  if (!client) throw new ChatError("Client not found.", 404);

  const party = input.party.trim().replace(/\s+/g, " ");
  if (party.length < 2) throw new ChatError("Enter the party name.", 400);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new ChatError("Enter the invoice date.", 400);
  const lines = input.lines.filter((line) => line.description.trim() && line.quantity > 0 && line.rate >= 0);
  if (lines.length === 0) throw new ChatError("Add at least one item line with a quantity and rate.", 400);
  if (lines.some((line) => line.gstRate < 0 || line.gstRate > 40)) throw new ChatError("GST rate must be between 0 and 40.", 400);

  let gstin = (input.gstin ?? "").trim().toUpperCase();
  if (gstin) {
    const check = validatePartyGstin(gstin);
    if (!check.ok) throw new ChatError("That GSTIN is not valid. Check the 15 characters, or leave it empty for an unregistered party.", 400);
    gstin = check.gstin;
  }
  const taxed = lines.some((line) => line.gstRate > 0);
  const place = placeOfSupply(client.gstin || client.businessState, input.partyState, gstin);
  if (taxed && !place.known) {
    throw new ChatError(
      client.gstin || client.businessState
        ? "Choose the party's state (or enter their GSTIN). It decides whether CGST + SGST or IGST applies."
        : "Set your own GSTIN or state on the client profile first. It decides whether CGST + SGST or IGST applies.",
      400,
    );
  }
  const guard = await checkWorkspaceWriteGuard(workspaceId, input.date);
  if (!guard.allowed) throw new ChatError(guard.code === "PERIOD_LOCKED" ? "That date is in a locked period." : "Saving entries is paused for this business.", 403);

  const entry = buildInvoiceEntry({
    kind: input.kind,
    party,
    intraState: place.intraState,
    mode: input.mode,
    bankName: input.bankName,
    roundToRupee: input.roundOff === true,
    lines: lines.map((line) => ({ amount: Math.round(line.quantity * line.rate * 100) / 100, gstRate: line.gstRate })),
  });
  const cgst = entry.rates.reduce((sum, rate) => sum + rate.cgstPaise, 0);
  const sgst = entry.rates.reduce((sum, rate) => sum + rate.sgstPaise, 0);
  const igst = entry.rates.reduce((sum, rate) => sum + rate.igstPaise, 0);
  const typed = (input.number ?? "").trim();
  if (typed) {
    const clash = await prisma.voucherDraft.findFirst({
      where: { clientId: client.id, kind: input.kind, voucherNumber: typed, status: { not: "CANCELLED" }, ...(input.kind === "PURCHASE" ? { partyLedger: { equals: party, mode: "insensitive" as const } } : {}) },
      select: { id: true },
    });
    if (clash) throw new ChatError(input.kind === "SALES" ? "Invoice number " + typed + " is already used." : "Bill " + typed + " from " + party + " is already entered.", 409);
  }

  const voucher = await prisma.$transaction(async (tx) => {
    const number = typed || (await nextVoucherNumber(tx, client.id, input.kind, input.kind === "SALES" ? "SAL-" : "PUR-"));
    const created = await tx.voucherDraft.create({
      data: {
        workspaceId,
        clientId: client.id,
        kind: input.kind,
        voucherDate: input.date,
        voucherNumber: number,
        partyLedger: party,
        accountLedger: input.kind === "SALES" ? "Sales Accounts" : "Purchase Accounts",
        amount: fixed(entry.totalPaise),
        taxable: fixed(entry.taxablePaise),
        cgst: cgst ? fixed(cgst) : "",
        sgst: sgst ? fixed(sgst) : "",
        igst: igst ? fixed(igst) : "",
        gstin,
        narration: (input.narration ?? "").slice(0, 240),
        source: "MANUAL",
        status: "PUSHED",
        ledgerEntries: entry.entries as unknown as Prisma.InputJsonValue,
        lines: {
          create: lines.map((line) => ({
            description: line.description.trim().slice(0, 120),
            hsn: (line.hsn ?? "").trim().slice(0, 16),
            quantity: String(line.quantity),
            rate: String(line.rate),
            amount: (Math.round(line.quantity * line.rate * 100) / 100).toFixed(2),
            gstRate: String(line.gstRate),
          })),
        },
      },
    });
    const known = await tx.party.findFirst({ where: { clientId: client.id, name: { equals: party, mode: "insensitive" } } });
    if (!known && !/^cash$/i.test(party)) {
      await tx.party.create({ data: { workspaceId, clientId: client.id, name: party, gstin, state: place.partyStateCode } });
    } else if (known && ((gstin && !known.gstin) || (place.partyStateCode && !known.state))) {
      await tx.party.update({ where: { id: known.id }, data: { gstin: known.gstin || gstin, state: known.state || place.partyStateCode } });
    }
    await recordAuditLog(
      {
        workspaceId,
        clientId: client.id,
        actor,
        action: "CREATE_" + input.kind,
        voucherId: created.id,
        voucherNumber: created.voucherNumber,
        waMessageId: null,
        rawMessage: "Desk invoice",
        payload: { amount: created.amount, party, entries: entry.entries },
      },
      tx,
    );
    return created;
  });

  // Stock never stops an invoice from saving; lines that match no item are reported back.
  const stock = await applyVoucherStock(
    { id: client.id, workspaceId },
    { id: voucher.id, kind: voucher.kind, voucherDate: voucher.voucherDate },
    { source: "MANUAL", items: lines.map((line) => ({ name: line.description.trim(), hsn: line.hsn, qty: line.quantity, unit: line.unit ?? "", rate: line.rate, gstRate: line.gstRate, amount: Math.round(line.quantity * line.rate * 100) / 100 })) },
  );
  return {
    id: voucher.id,
    number: voucher.voucherNumber,
    total: voucher.amount,
    taxable: voucher.taxable,
    cgst: fixed(cgst),
    sgst: fixed(sgst),
    igst: fixed(igst),
    roundOff: fixed(entry.roundOffPaise),
    intraState: place.intraState,
    stockNote: stock.note.trim(),
    notInStock: stock.unmatched.map((line) => line.name),
  };
}
