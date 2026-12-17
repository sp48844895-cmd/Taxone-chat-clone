import "server-only";

import QRCode from "qrcode";

import { prisma } from "@/lib/db";
import { buildInvoice, upiLink, type InvoiceModel } from "@/lib/invoice/model";
import { formatPhone } from "@/lib/phone";

/** The invoice for one voucher: seller is the books' owner (the client record), buyer is the matching party. */
export async function invoiceFor(voucherId: string): Promise<InvoiceModel | null> {
  const voucher = await prisma.voucherDraft.findUnique({
    where: { id: voucherId },
    include: { lines: true, client: { select: { id: true, name: true, phone: true, gstin: true, email: true } }, workspace: { select: { bankName: true, bankAccount: true, bankIfsc: true, upiId: true } } },
  });
  if (!voucher) {
    return null;
  }
  const party = await prisma.party.findFirst({
    where: { clientId: voucher.clientId, name: { equals: voucher.partyLedger, mode: "insensitive" } },
    select: { name: true, gstin: true, phone: true, email: true },
  });
  const taken = voucher.kind === "SALES" || voucher.kind === "PURCHASE"
    ? await prisma.voucherDraft.findMany({ where: { clientId: voucher.clientId, billId: voucher.id, kind: voucher.kind === "PURCHASE" ? "PAYMENT" : "RECEIPT" }, select: { amount: true } })
    : [];
  const model = buildInvoice({
    voucher,
    lines: voucher.lines,
    seller: {
      name: voucher.client.name,
      gstin: voucher.client.gstin ?? "",
      phone: voucher.client.phone ? formatPhone(voucher.client.phone) : "",
      email: voucher.client.email,
    },
    buyer: party ? { ...party, phone: party.phone ? formatPhone(party.phone) : "" } : null,
    bank: voucher.workspace,
    received: taken.reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
  });
  const upiId = model.bank?.upiId ?? "";
  if (upiId) {
    model.upiLink = upiLink(upiId, model.seller.name, model.paid ? model.paid.balance : model.totals.grand, model.number);
    const qr = QRCode.create(model.upiLink, { errorCorrectionLevel: "M" });
    const size = qr.modules.size;
    model.upiQr = Array.from({ length: size }, (_, row) => Array.from({ length: size }, (_, col) => Boolean(qr.modules.get(row, col))));
  }
  return model;
}
