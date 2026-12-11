import "server-only";

import { prisma } from "@/lib/db";
import { buildInvoice, type InvoiceModel } from "@/lib/invoice/model";
import { formatPhone } from "@/lib/phone";

/** The invoice for one voucher: seller is the books' owner (the client record), buyer is the matching party. */
export async function invoiceFor(voucherId: string): Promise<InvoiceModel | null> {
  const voucher = await prisma.voucherDraft.findUnique({
    where: { id: voucherId },
    include: { lines: true, client: { select: { id: true, name: true, phone: true, gstin: true, email: true } } },
  });
  if (!voucher) {
    return null;
  }
  const party = await prisma.party.findFirst({
    where: { clientId: voucher.clientId, name: { equals: voucher.partyLedger, mode: "insensitive" } },
    select: { name: true, gstin: true, phone: true, email: true },
  });
  return buildInvoice({
    voucher,
    lines: voucher.lines,
    seller: {
      name: voucher.client.name,
      gstin: voucher.client.gstin ?? "",
      phone: voucher.client.phone ? formatPhone(voucher.client.phone) : "",
      email: voucher.client.email,
    },
    buyer: party ? { ...party, phone: party.phone ? formatPhone(party.phone) : "" } : null,
  });
}
