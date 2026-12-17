import "server-only";

import * as XLSX from "xlsx";

import type { Prisma, VoucherKind, VoucherSource, VoucherStatus } from "@prisma/client";

import { prisma } from "@/lib/db";
import { clientScope, type Viewer } from "@/server/access";
import { queueUndo } from "@/server/autopost";
import { invoiceFor } from "@/server/invoice";
import { ChatError } from "@/server/errors";
import { pushVouchers } from "@/server/tally";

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
  const [vouchers, clients, ledgers, audits] = await Promise.all([
    prisma.voucherDraft.findMany({ where, include: { lines: true, client: { select: { name: true } } }, orderBy: { voucherDate: "desc" }, take: 300 }),
    prisma.client.findMany({ where: clientScope(workspaceId, viewer), orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.tallyLedger.findMany({ where: { workspaceId }, orderBy: { name: "asc" }, take: 400 }),
    prisma.tallyAudit.findMany({ where: { workspaceId }, orderBy: { createdAt: "desc" }, take: 80 }),
  ]);
  const summary = filters.clientId
    ? {
        count: vouchers.length,
        total: vouchers.reduce((sum, voucher) => sum + Number(voucher.amount || 0), 0).toFixed(2),
        queued: vouchers.filter((voucher) => voucher.status === "QUEUED").length,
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
    masters: {
      ledgers: ledgers.map((ledger) => ({ name: ledger.name, parent: ledger.parent, company: ledger.companyName })),
      groups: [...new Set(ledgers.map((ledger) => ledger.parent).filter(Boolean))],
      stock: audits.filter((entry) => entry.kind === "STOCKITEM" || entry.kind === "UNIT").map((entry) => ({ kind: entry.kind, name: entry.name })),
    },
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

export async function retryVoucher(workspaceId: string, voucherId: string, viewer: Viewer) {
  const voucher = await prisma.voucherDraft.findFirst({ where: { id: voucherId, client: clientScope(workspaceId, viewer) } });
  if (!voucher) {
    throw new ChatError("Voucher not found.", 404);
  }
  await prisma.voucherDraft.update({ where: { id: voucher.id }, data: { status: "FAILED", error: null } });
  const jobId = await pushVouchers(workspaceId, voucher.clientId, [voucher.id], viewer);
  await prisma.syncLog.create({
    data: { workspaceId, clientId: voucher.clientId, voucherId, jobId, status: "QUEUED", message: "Retry queued for the connector." },
  });
}

export async function undoVoucher(workspaceId: string, voucherId: string, viewer: Viewer) {
  const voucher = await prisma.voucherDraft.findFirst({ where: { id: voucherId, client: clientScope(workspaceId, viewer) } });
  if (!voucher) {
    throw new ChatError("Voucher not found.", 404);
  }
  const audit = await prisma.tallyAudit.findFirst({
    where: { workspaceId, clientId: voucher.clientId, kind: "VOUCHER", name: voucher.voucherNumber, undoneAt: null },
    orderBy: { createdAt: "desc" },
  });
  if (!audit) {
    throw new ChatError("This voucher has no Tally undo record yet.", 400);
  }
  await queueUndo(workspaceId, audit.id, viewer);
  await prisma.syncLog.create({
    data: { workspaceId, clientId: voucher.clientId, voucherId, status: "UNDO", message: "Undo queued." },
  });
}

/**
 * Deletes an invoice that is not in Tally yet. Its stock movements go with it, which puts the
 * stock back. A queued Tally push for it is dropped so the connector does not send it later.
 */
export async function deleteVoucher(workspaceId: string, voucherId: string, viewer: Viewer) {
  if (viewer.role === "CLIENT") {
    throw new ChatError("Only your accountant can delete entries.", 403);
  }
  const voucher = await prisma.voucherDraft.findFirst({ where: { id: voucherId, client: clientScope(workspaceId, viewer) } });
  if (!voucher) {
    throw new ChatError("Voucher not found.", 404);
  }
  if (voucher.status === "PUSHED") {
    throw new ChatError("This voucher is already in Tally. Undo it in Tally first.", 409);
  }
  const jobs = await prisma.tallyJob.findMany({
    where: { workspaceId, clientId: voucher.clientId, type: "PUSH_VOUCHERS", status: { in: ["QUEUED", "CLAIMED", "FAILED"] } },
  });
  const withVoucher = jobs.filter((job) => jobVoucherIds(job.payload).includes(voucher.id));
  if (withVoucher.some((job) => job.status === "CLAIMED")) {
    throw new ChatError("The Tally connector is sending this voucher right now. Try again in a minute.", 409);
  }
  for (const job of withVoucher) {
    const payload = job.payload as { vouchers?: { id?: string }[] } & Record<string, unknown>;
    const left = (payload.vouchers ?? []).filter((item) => item?.id !== voucher.id);
    await prisma.tallyJob.update({
      where: { id: job.id },
      data: left.length
        ? { payload: { ...payload, vouchers: left } as Prisma.InputJsonValue }
        : { status: "FAILED", attempts: 99, error: "Cancelled: the voucher was deleted.", finishedAt: new Date() },
    });
  }
  await prisma.voucherDraft.delete({ where: { id: voucher.id } });
  await prisma.syncLog.create({
    data: { workspaceId, clientId: voucher.clientId, status: "DELETED", message: "Voucher " + voucher.voucherNumber + " deleted; its stock entries were reversed." },
  });
  return { deleted: true };
}

function jobVoucherIds(payload: unknown): string[] {
  const vouchers = (payload as { vouchers?: unknown } | null)?.vouchers;
  return Array.isArray(vouchers) ? vouchers.map((item) => (item as { id?: unknown })?.id).filter((id): id is string => typeof id === "string") : [];
}

export async function exportBooks(workspaceId: string, viewer: Viewer, format: "csv" | "xlsx", filters: { clientId?: string; from?: string; to?: string; kind?: string; status?: string; source?: string }) {
  const data = await listBooks(workspaceId, viewer, filters);
  const rows = [["Date", "Number", "Client", "Party", "Type", "Source", "Status", "Taxable", "CGST", "SGST", "IGST", "Total"], ...data.vouchers.map((voucher) => [
    voucher.date, voucher.number, voucher.clientName, voucher.party, voucher.kind, voucher.source, voucher.status, voucher.taxable, voucher.cgst, voucher.sgst, voucher.igst, voucher.amount,
  ])];
  if (format === "csv") {
    return { mime: "text/csv", filename: "vouchers.csv", body: rows.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\n") };
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "Vouchers");
  const body = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename: "vouchers.xlsx", body };
}
