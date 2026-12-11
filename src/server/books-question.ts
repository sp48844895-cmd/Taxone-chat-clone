import "server-only";

import { prisma } from "@/lib/db";
import { partyTokens } from "@/lib/desk/party-match";
import { botReply, isCollectingReplies } from "@/server/bot-reply";
import { deliverDocument } from "@/lib/whatsapp/send";
import { taxInvoicePdf } from "@/lib/pdf/tax-invoice";
import { invoiceFor } from "@/server/invoice";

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
    select: { kind: true, voucherDate: true, voucherNumber: true, partyLedger: true, amount: true, taxable: true, cgst: true, sgst: true, igst: true },
  });
  const rows = party ? vouchers.filter((row) => row.partyLedger.toLowerCase() === party.toLowerCase() || mentions(row.partyLedger, party)) : vouchers;
  const sum = (kind: string, field: "amount" | "taxable") => rows.filter((row) => row.kind === kind).reduce((total, row) => total + num(row[field] || row.amount), 0);
  const count = (kind: string) => rows.filter((row) => row.kind === kind).length;
  const sales = sum("SALES", "amount");
  const purchases = sum("PURCHASE", "amount");
  const receipts = sum("RECEIPT", "amount");
  const payments = sum("PAYMENT", "amount");
  const lines: string[] = [];

  if (party) {
    lines.push(party + " ka hisab:");
    for (const row of rows) {
      const label = row.kind === "SALES" ? "Sale" : row.kind === "PURCHASE" ? "Purchase" : row.kind === "RECEIPT" ? "Receipt" : row.kind === "PAYMENT" ? "Payment" : row.kind;
      lines.push("• " + row.voucherDate + " " + label + " " + row.voucherNumber + ": " + money(num(row.amount)));
    }
    if (rows.length === 0) {
      lines.push("Is party ki koi entry nahi hai.");
    }
    if (count("SALES") || count("RECEIPT")) {
      const net = sales - receipts;
      lines.push("Sale " + money(sales) + ", Receipt " + money(receipts) + (net < 0 ? " → Customer ka advance: " + money(-net) : " → Lena (receivable): " + money(net)));
    }
    if (count("PURCHASE") || count("PAYMENT")) {
      const net = purchases - payments;
      lines.push("Purchase " + money(purchases) + ", Payment " + money(payments) + (net < 0 ? " → Supplier ko zyada diya (advance): " + money(-net) : " → Dena (payable): " + money(net)));
    }
    await botReply(client, lines.join("\n"), false);
    return true;
  }

  if (asksOutstanding) {
    const byParty = new Map<string, { sales: number; receipts: number; purchases: number; payments: number }>();
    for (const row of vouchers) {
      const key = row.partyLedger || "Unknown";
      const item = byParty.get(key) ?? { sales: 0, receipts: 0, purchases: 0, payments: 0 };
      if (row.kind === "SALES") item.sales += num(row.amount);
      if (row.kind === "RECEIPT") item.receipts += num(row.amount);
      if (row.kind === "PURCHASE") item.purchases += num(row.amount);
      if (row.kind === "PAYMENT") item.payments += num(row.amount);
      byParty.set(key, item);
    }
    const receivable: string[] = [];
    const payable: string[] = [];
    let totalR = 0;
    let totalP = 0;
    for (const [name, item] of byParty) {
      const r = item.sales - item.receipts;
      const p = item.purchases - item.payments;
      if (r > 0.004) {
        receivable.push("• " + name + ": " + money(r));
        totalR += r;
      } else if (r < -0.004) {
        receivable.push("• " + name + ": advance " + money(-r));
      }
      if (p > 0.004) {
        payable.push("• " + name + ": " + money(p));
        totalP += p;
      } else if (p < -0.004) {
        payable.push("• " + name + ": advance diya " + money(-p));
      }
    }
    lines.push("Outstanding:");
    lines.push("Lena hai (customers se): " + money(totalR));
    lines.push(...receivable);
    lines.push("Dena hai (suppliers ko): " + money(totalP));
    lines.push(...payable);
    if (byParty.size === 0) {
      lines.push("Koi outstanding nahi hai.");
    }
    await botReply(client, lines.join("\n"), false);
    return true;
  }

  const gst = (kind: string) => rows.filter((row) => row.kind === kind).reduce((total, row) => total + num(row.cgst) + num(row.sgst) + num(row.igst), 0);
  if (asksSale) {
    lines.push("Total sale: " + money(sales) + " (" + count("SALES") + " bill, taxable " + money(sum("SALES", "taxable")) + " + GST " + money(gst("SALES")) + ")");
  }
  if (asksPurchase) {
    lines.push("Total purchase: " + money(purchases) + " (" + count("PURCHASE") + " bill, taxable " + money(sum("PURCHASE", "taxable")) + " + GST " + money(gst("PURCHASE")) + ")");
  }
  if (!asksSale && !asksPurchase && RECEIPT.test(text)) {
    lines.push("Total receipt: " + money(receipts) + " (" + count("RECEIPT") + ")");
  }
  if (!asksSale && !asksPurchase && PAYMENT.test(text)) {
    lines.push("Total payment: " + money(payments) + " (" + count("PAYMENT") + ")");
  }
  if (asksPurchase && !asksSale) {
    for (const row of rows.filter((item) => item.kind === "PURCHASE")) {
      lines.push("• " + row.voucherDate + " " + row.partyLedger + " " + row.voucherNumber + ": " + money(num(row.amount)));
    }
  }
  if (asksSale && !asksPurchase) {
    for (const row of rows.filter((item) => item.kind === "SALES")) {
      lines.push("• " + row.voucherDate + " " + row.partyLedger + " " + row.voucherNumber + ": " + money(num(row.amount)));
    }
  }
  lines.push("Party ka hisab dekhne ke liye party ka naam likhiye, jaise: Akash Trader ka hisab");
  await botReply(client, lines.join("\n"), false);
  return true;
}

/** Sends the GST tax invoice PDF for a saved sale or purchase right away. */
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
