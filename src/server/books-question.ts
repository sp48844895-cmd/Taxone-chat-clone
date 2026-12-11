import "server-only";

import { prisma } from "@/lib/db";
import { balanceLabel, buildLedger, summarizeParties, type LedgerVoucher } from "@/lib/desk/party-ledger";
import { outstandingText, summaryText } from "@/lib/desk/report-text";
import { partyTokens } from "@/lib/desk/party-match";
import { botReply, isCollectingReplies } from "@/server/bot-reply";
import { deliverDocument } from "@/lib/whatsapp/send";
import { taxInvoicePdf } from "@/lib/pdf/tax-invoice";
import { invoiceFor } from "@/server/invoice";
import { requestedNumber } from "@/lib/desk/pdf-request";
export { isPdfRequest } from "@/lib/desk/pdf-request";

type Client = { id: string; workspaceId: string; phone: string; name: string };

const QUESTION = /\?|\b(batao|bataiye|bata|dikhao|dikhaiye|kitna|kitne|kitni|total|report|summary|hisab|hisaab|show|tell|how much|kya hua|list)\b/i;
const SALE = /\b(sale|sales|bikri|bikree|becha|sold)\b/i;
const PURCHASE = /\b(purchase|purchases|kharid|khareed|kharida|kharcha|kharch|kharche|kharchaa|expense|expenses|maal kharida)\b/i;
const OUTSTANDING = /\b(outstanding|baki|baaki|baqi|bakaya|udhar|udhaar|lena|dena|receivable|payable|balance)\b/i;
const PAYMENT = /\b(payment|payments|bhugtan|paid)\b/i;
const RECEIPT = /\b(receipt|receipts|received|vasooli)\b/i;

const money = (value: number) => "₹" + value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (value: unknown) => Number(value ?? 0) || 0;

function mentions(text: string, name: string): boolean {
  const words = new Set(partyTokens(text));
  const tokens = partyTokens(name).filter((token) => token.length >= 3);
  return tokens.length > 0 && tokens.every((token) => words.has(token));
}

/**
 * Answers questions about the customer's own books in plain text: totals of sale and purchase,
 * one party's hisab, outstanding. Returns false when the message is not such a question.
 */
export async function answerBooksQuestion(client: Client, body: string): Promise<boolean> {
  const text = body.trim();
  const parties = await prisma.party.findMany({ where: { clientId: client.id }, select: { name: true } });
  const party = parties.map((row) => row.name).filter((name) => mentions(text, name)).sort((a, b) => b.length - a.length)[0] ?? "";
  const asksSale = SALE.test(text);
  const asksPurchase = PURCHASE.test(text);
  const asksOutstanding = OUTSTANDING.test(text);
  const question = QUESTION.test(text);
  const shortPartyAsk = Boolean(party) && text.split(/\s+/).length <= 6 && !/\d{3,}/.test(text);
  if (!question && !shortPartyAsk) {
    return false;
  }
  if (!party && !asksSale && !asksPurchase && !asksOutstanding && !PAYMENT.test(text) && !RECEIPT.test(text)) {
    return false;
  }
  const vouchers = await prisma.voucherDraft.findMany({
    where: { clientId: client.id },
    orderBy: { voucherDate: "asc" },
    select: { id: true, status: true, createdAt: true, kind: true, voucherDate: true, voucherNumber: true, partyLedger: true, amount: true, taxable: true, cgst: true, sgst: true, igst: true },
  });
  const rows = party ? vouchers.filter((row) => row.partyLedger.toLowerCase() === party.toLowerCase() || mentions(row.partyLedger, party)) : vouchers;
  const lines: string[] = [];

  if (party) {
    // Same figures as the Parties page ledger: Dr = lena hai, Cr = dena hai.
    const ledger = buildLedger(rows as LedgerVoucher[]);
    const summary = summarizeParties([{ id: "", name: party, gstin: "", phone: "", email: "" }], rows as LedgerVoucher[])[0]!;
    lines.push(party + " ka hisab:");
    for (const row of ledger.rows) {
      const label = row.kind === "SALES" ? "Sale" : row.kind === "PURCHASE" ? "Purchase" : row.kind === "RECEIPT" ? "Receipt" : row.kind === "PAYMENT" ? "Payment" : row.kind;
      lines.push("• " + row.date + " " + label + " " + row.number + ": " + money(row.debit || row.credit) + " (" + money(Math.abs(row.balance)) + (row.balance < -0.004 ? " Cr" : " Dr") + ")");
    }
    if (ledger.rows.length === 0) {
      lines.push("Is party ki koi entry nahi hai.");
    }
    lines.push("Sale " + money(summary.sales) + " · Purchase " + money(summary.purchases) + " · Payment " + money(summary.payments) + " · Receipt " + money(summary.receipts) + " · Entries " + summary.entries);
    const label = balanceLabel(ledger.closing);
    lines.push(label === "Settled" ? "Balance: settled (koi lena-dena nahi)" : (label === "Lena hai" ? "Lena hai: " : "Dena hai: ") + money(Math.abs(ledger.closing)));
    await botReply(client, lines.join("\n"), false);
    return true;
  }

  if (asksOutstanding) {
    await botReply(client, outstandingText(vouchers as LedgerVoucher[], "0000-01-01", "9999-12-31").replace(" (01-01-0000 se 31-12-9999)", " (ab tak)"), false);
    return true;
  }

  if (asksSale && asksPurchase) {
    const a = summaryText("sales", vouchers as LedgerVoucher[], "0000-01-01", "9999-12-31").replace(" (01-01-0000 se 31-12-9999)", " (ab tak)");
    const b = summaryText("purchases", vouchers as LedgerVoucher[], "0000-01-01", "9999-12-31").replace(" (01-01-0000 se 31-12-9999)", " (ab tak)");
    await botReply(client, a + "\n\n" + b, false);
    return true;
  }
  if (asksSale || asksPurchase || RECEIPT.test(text) || PAYMENT.test(text)) {
    if (!asksSale && !asksPurchase) {
      const kind = RECEIPT.test(text) ? "RECEIPT" : "PAYMENT";
      const list = vouchers.filter((row) => row.kind === kind);
      const total = list.reduce((sum, row) => sum + num(row.amount), 0);
      await botReply(client, "*" + (kind === "RECEIPT" ? "Total receipt" : "Total payment") + ":* " + money(total) + " (" + list.length + " entries)", false);
      return true;
    }
    await botReply(client, summaryText(asksSale ? "sales" : "purchases", vouchers as LedgerVoucher[], "0000-01-01", "9999-12-31").replace(" (01-01-0000 se 31-12-9999)", " (ab tak)"), false);
    return true;
  }
  return false;
}

/** Sends the GST tax invoice PDF for a saved sale or purchase, when the customer asks for it. */
export async function sendVoucherInvoice(client: Client, voucherId: string): Promise<void> {
  try {
    const invoice = await invoiceFor(voucherId);
    if (!invoice) {
      return;
    }
    const pdf = taxInvoicePdf(invoice);
    const filename = (invoice.number || "invoice").replace(/[^A-Za-z0-9-_]/g, "_") + ".pdf";
    const caption = invoice.title + " " + invoice.number + " · " + invoice.buyer.name + " · " + money(invoice.totals.grand);
    let status: "MOCK" | "SENT" = "MOCK";
    let waMessageId = "";
    let mediaId = "";
    if (!isCollectingReplies()) {
      const delivered = await deliverDocument(client.phone, filename, caption, pdf);
      status = delivered.status;
      waMessageId = delivered.waMessageId;
      mediaId = delivered.mediaId;
    }
    const message = await prisma.message.create({
      data: { workspaceId: client.workspaceId, clientId: client.id, direction: "OUTBOUND", type: "DOCUMENT", body: caption, status, waMessageId: waMessageId || null, mediaFilename: filename, mediaMime: "application/pdf", mediaId: mediaId || null },
    });
    await prisma.outboundFile.create({ data: { messageId: message.id, filename, mime: "application/pdf", bytes: new Uint8Array(pdf) } });
    if (!mediaId) {
      await prisma.message.update({ where: { id: message.id }, data: { mediaId: message.id } });
    }
  } catch (error) {
    console.warn("[invoice] could not send invoice PDF:", error instanceof Error ? error.message : error);
  }
}

/** Sends the PDF of the asked invoice, or of the last saved sale / purchase when no number is given. */
export async function handlePdfRequest(client: Client, body: string): Promise<void> {
  const number = requestedNumber(body);
  const bills = await prisma.voucherDraft.findMany({
    where: { clientId: client.id, kind: { in: ["SALES", "PURCHASE"] } },
    orderBy: { createdAt: "desc" },
    take: 200,
    select: { id: true, voucherNumber: true },
  });
  const norm = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  let target: { id: string; voucherNumber: string } | undefined = bills[0];
  if (number) {
    const wanted = norm(number);
    target = bills.find((bill) => norm(bill.voucherNumber) === wanted) ?? bills.find((bill) => /^\d+$/.test(wanted) && norm(bill.voucherNumber).replace(/^[A-Z]+/, "").replace(/^0+/, "") === wanted.replace(/^0+/, ""));
    if (!target) {
      await botReply(client, number + " number ka koi invoice nahi mila." + (bills[0] ? " Aakhri invoice: " + bills[0].voucherNumber + ". Uske liye 'pdf bhejo' likhiye." : ""), false);
      return;
    }
  }
  if (!target) {
    await botReply(client, "Abhi koi sale ya purchase entry nahi hai, isliye PDF nahi bhej sakta.", false);
    return;
  }
  await sendVoucherInvoice(client, target.id);
}
