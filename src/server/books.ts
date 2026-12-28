import "server-only";

import * as XLSX from "xlsx";

import type { Prisma, VoucherKind, VoucherSource, VoucherStatus } from "@prisma/client";

import { prisma } from "@/lib/db";
import { clientScope, type Viewer } from "@/server/access";
import { invoiceFor } from "@/server/invoice";
import { ChatError } from "@/server/errors";
import { deriveLines } from "@/lib/ledger/derive";
import { checkWorkspaceWriteGuard, createReversalVoucher } from "@/server/phase3-trust";

export async function listBooks(
  workspaceId: string,
  viewer: Viewer,
  filters: { clientId?: string; from?: string; to?: string; kind?: string; status?: string; source?: string },
) {
  const where: Prisma.VoucherDraftWhereInput = {
    client: clientScope(workspaceId, viewer),
    ...(filters.clientId ? { clientId: filters.clientId } : {}),
    ...(filters.from || filters.to ? { voucherDate: { gte: filters.from, lte: filters.to } } : {}),
    ...(filters.kind ? { kind: filters.kind as VoucherKind } : {}),
    ...(filters.status ? { status: filters.status as VoucherStatus } : {}),
    ...(filters.source ? { source: filters.source as VoucherSource } : {}),
  };
  const [vouchers, clients] = await Promise.all([
    prisma.voucherDraft.findMany({ where, include: { lines: true, client: { select: { name: true } } }, orderBy: { voucherDate: "desc" }, take: 300 }),
    prisma.client.findMany({ where: clientScope(workspaceId, viewer), orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  const summary = filters.clientId
    ? {
        count: vouchers.length,
        total: vouchers.reduce((sum, voucher) => sum + Number(voucher.amount || 0), 0).toFixed(2),
      }
    : null;
  return {
    clients,
    summary,
    vouchers: vouchers.map((voucher) => ({
      id: voucher.id,
      clientId: voucher.clientId,
      clientName: voucher.client.name,
      kind: voucher.kind,
      date: voucher.voucherDate,
      number: voucher.voucherNumber,
      party: voucher.partyLedger,
      amount: voucher.amount,
      gstin: voucher.gstin,
      taxable: voucher.taxable,
      cgst: voucher.cgst,
      sgst: voucher.sgst,
      igst: voucher.igst,
      source: voucher.source,
      status: voucher.status,
      error: voucher.error,
      lines: voucher.lines,
    })),
  };
}

export async function bookDetail(workspaceId: string, voucherId: string, viewer: Viewer) {
  const voucher = await prisma.voucherDraft.findFirst({
    where: { id: voucherId, client: clientScope(workspaceId, viewer) },
    include: { lines: true, client: { select: { name: true } } },
  });
  if (!voucher) {
    throw new ChatError("Voucher not found.", 404);
  }
  const logs = await prisma.syncLog.findMany({ where: { voucherId }, orderBy: { createdAt: "desc" } });
  const invoice = await invoiceFor(voucher.id);
  return { voucher, logs, invoice };
}

/**
 * Removes a voucher from the books.
 *
 * An entry that reached the books is never erased: it is cancelled and a
 * reversal voucher is written against it, so the ledger and the audit trail
 * still show what was entered and that it was undone. Its stock movements
 * are removed, which puts the stock back. Only a draft that never posted
 * (no amount, or figures that could not be posted) is deleted outright.
 */
export async function deleteVoucher(workspaceId: string, voucherId: string, viewer: Viewer) {
  if (viewer.role === "CLIENT") {
    throw new ChatError("Only your accountant can delete entries.", 403);
  }
  const voucher = await prisma.voucherDraft.findFirst({ where: { id: voucherId, client: clientScope(workspaceId, viewer) } });
  if (!voucher) {
    throw new ChatError("Voucher not found.", 404);
  }
  if (voucher.status === "CANCELLED") {
    throw new ChatError("This entry is already cancelled.", 400);
  }
  if (voucher.reversesId) {
    throw new ChatError("This is a reversal entry and cannot be removed.", 400);
  }
  const guard = await checkWorkspaceWriteGuard(workspaceId, voucher.voucherDate);
  if (!guard.allowed) {
    throw new ChatError(guard.reason || "Entries for this period are locked.", 403);
  }
  const neverPosted = !(Number(voucher.amount) > 0) || !deriveLines(voucher).ok;
  if (neverPosted) {
    await prisma.voucherDraft.delete({ where: { id: voucher.id } });
    await prisma.syncLog.create({
      data: { workspaceId, clientId: voucher.clientId, status: "DELETED", message: "Draft " + voucher.voucherNumber + " deleted; it had not reached the books." },
    });
    return { deleted: true, reversed: false };
  }
  const reversal = await prisma.$transaction(async (tx) => {
    const created = await createReversalVoucher(
      { workspaceId, clientId: voucher.clientId, originalVoucherId: voucher.id, reason: "Cancelled from the desk: " + voucher.voucherNumber, source: "MANUAL" },
      tx,
    );
    await tx.stockMovement.deleteMany({ where: { voucherId: voucher.id } });
    await tx.syncLog.create({
      data: {
        workspaceId,
        clientId: voucher.clientId,
        voucherId: voucher.id,
        status: "DELETED",
        message: "Voucher " + voucher.voucherNumber + " cancelled with reversal " + (created?.reversalNumber ?? "") + "; its stock entries were put back.",
      },
    });
    return created;
  });
  return { deleted: true, reversed: true, reversalNumber: reversal?.reversalNumber ?? "" };
}

export async function exportBooks(workspaceId: string, viewer: Viewer, format: "csv" | "xlsx", filters: { clientId?: string; from?: string; to?: string; kind?: string; status?: string; source?: string }) {
  const data = await listBooks(workspaceId, viewer, filters);
  const rows = [["Date", "Number", "Client", "Party", "Type", "Source", "Status", "Taxable", "CGST", "SGST", "IGST", "Total"], ...data.vouchers.map((voucher) => [
    voucher.date, voucher.number, voucher.clientName, voucher.party, voucher.kind, voucher.source, voucher.status, voucher.taxable, voucher.cgst, voucher.sgst, voucher.igst, voucher.amount,
  ])];
  if (format === "csv") {
    return { mime: "text/csv", filename: "vouchers.csv", body: rows.map((row) => row.map((cell) => '"' + String(cell).replaceAll('"', '""') + '"').join(",")).join("\n") };
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Vouchers");
  const body = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename: "vouchers.xlsx", body };
}
