import "server-only";

import { prisma } from "@/lib/db";
import { askedPartyName, asksDetails, entriesText, findParty, partyHisabText, partyRows, type MoneyLine } from "@/lib/desk/books-answer";
import { parseAmount } from "@/lib/desk/nlu";
import type { LedgerVoucher } from "@/lib/desk/party-ledger";
import { inPeriod, periodDate, readPeriod } from "@/lib/desk/period";
import { outstandingText, summaryText } from "@/lib/desk/report-text";
import { partyTokens } from "@/lib/desk/party-match";
import { botReply, isCollectingReplies } from "@/server/bot-reply";
import { deliverDocument } from "@/lib/whatsapp/send";
import { taxInvoicePdf } from "@/lib/pdf/tax-invoice";
import { invoiceFor } from "@/server/invoice";
import { requestedNumber } from "@/lib/desk/pdf-request";
import { threadOf } from "@/server/conversation";
export { isPdfRequest } from "@/lib/desk/pdf-request";

type Client = { id: string; workspaceId: string; phone: string; name: string };

const QUESTION = /\?|\b(batao|bataiye|bata|dikhao|dikhaiye|dikha|kitna|kitne|kitni|total|report|summary|hisab|hisaab|show|tell|how much|kya hua|list|details?|detail|vivran|khata|khaata|ledger|statement|history|entries|entry|transactions?|bhejo|bhejiye|send)\b/i;
const SALE = /\b(sale|sales|bikri|bikree|becha|sold)\b/i;
const PURCHASE = /\b(purchase|purchases|kharid|khareed|kharida|maal kharida)\b/i;
const OUTSTANDING = /\b(outstanding|baki|baaki|baqi|bakaya|udhar|udhaar|lena|dena|receivable|payable|balance)\b/i;
const PAYMENT = /\b(payment|payments|bhugtan|paid)\b/i;
const RECEIPT = /\b(receipt|receipts|received|vasooli)\b/i;
/** Income / expense questions belong to the money flow. */
const MONEY_WORDS = /\b(income|aamdani|amdani|kamai|kamaai|kharcha|kharche|kharch|kharchaa|expenses?|profit|loss|munafa|nuksan)\b/i;
/** Wording of a question rather than an entry, when the message also carries a number. */
const STRONG_QUESTION = /\?|\b(batao|bataiye|dikhao|dikhaiye|kitna|kitne|kitni|bhejo|bhejiye|show|list|details?|detail|hisab|hisaab|khata|ledger|statement|entries|transactions?|report|summary)\b/i;

const money = (value: number) => "₹" + value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (value: unknown) => Number(value ?? 0) || 0;
const FOOTER = /\n\n_Sirf aapke khud ke books\. Excel aur PDF saath me hai\._$/;

/** A number in the message that is money, not a date or the asked period. */
function carriesAmount(text: string): boolean {
  const withoutDates = text
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\s*(?:-|–|to|se)\s*\d{1,2}(?:st|nd|rd|th)?\b/gi, " ")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)?\s*(?:of\s+)?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s*,?\s*20\d{2})?/gi, " ")
    .replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b/gi, " ")
    .replace(/\b(?:last|pichle|pichhle)\s+\d{1,3}\s*(?:days|din)\b/gi, " ")
    .replace(/\b20\d{2}\b/g, " ");
  return Boolean(parseAmount(withoutDates));
}

type BooksOptions = { now?: Date; early?: boolean };

/**
 * Answers questions about the customer's own books in plain text: one party's hisab, entries of a date or
 * period ("11 dec ki entries", "1-15 dec ka hisab"), totals of sale and purchase, outstanding. Returns false
 * when the message is not such a question. early=true (before the income / expense reader) answers only
 * party questions and date-wise entry lists, so "petrol 500" and "kharcha kitna hua" still reach the money flow.
 */
export async function answerBooksQuestion(client: Client, body: string, options: BooksOptions = {}): Promise<boolean> {
  const text = body.trim();
  const now = options.now ?? new Date();
  const period = readPeriod(text, now);
  const question = QUESTION.test(text);
  const strong = STRONG_QUESTION.test(text);
  // "Ramesh ko 5000 dena hai" is an entry to make, not a question about outstanding.
  if (carriesAmount(text) && !strong) {
    return false;
  }
  const details = asksDetails(text);
  const parties = await prisma.party.findMany({ where: { clientId: client.id }, select: { name: true } });
  const voucherNames = await prisma.voucherDraft.findMany({ where: { clientId: client.id }, distinct: ["partyLedger"], select: { partyLedger: true } });
  const names = [...parties.map((row) => row.name), ...voucherNames.map((row) => row.partyLedger)].filter((name) => name && name.trim().length >= 2);
  const hit = findParty(text, names, details);
  const asked = details ? askedPartyName(text) : "";
  const shortPartyAsk = hit.kind === "one" && text.split(/\s+/).length <= 6 && !carriesAmount(text);
  const asksSale = SALE.test(text);
  const asksPurchase = PURCHASE.test(text);
  const asksOutstanding = OUTSTANDING.test(text);
  const asksMoney = MONEY_WORDS.test(text);
  const asksKind = asksSale || asksPurchase || PAYMENT.test(text) || RECEIPT.test(text);

  if (hit.kind === "many" && (question || details)) {
    await botReply(client, ["Is naam se " + hit.names.length + " party mili:", ...hit.names.map((name, index) => index + 1 + ". " + name), "", "Poora naam likh kar poochiye, jaise: details of " + hit.names[0]].join("\n"), false);
    return true;
  }
  if (hit.kind === "one" && (question || details || shortPartyAsk)) {
    const vouchers = await prisma.voucherDraft.findMany({
      where: { clientId: client.id },
      orderBy: { voucherDate: "asc" },
      select: { id: true, status: true, createdAt: true, kind: true, voucherDate: true, voucherNumber: true, partyLedger: true, amount: true, taxable: true, cgst: true, sgst: true, igst: true },
    });
    // Only this party's own entries: "XYZ" never pulls in "XYZ Traders".
    const rows = partyRows(vouchers as LedgerVoucher[], hit.name);
    await botReply(client, partyHisabText(hit.name, rows, period), false);
    return true;
  }
  if (asked && hit.kind === "none" && !asksKind && !asksOutstanding && !asksMoney && !period && details && !/\b(aaj|kal|today|yesterday)\b/i.test(asked)) {
    const close = names.filter((name) => partyTokens(name).some((token) => token.length >= 3 && partyTokens(asked).includes(token))).slice(0, 5);
    await botReply(
      client,
      "\"" + asked + "\" naam ki koi party nahi mili." + (close.length ? "\nMilte-julte naam: " + [...new Set(close)].join(", ") : "") + "\nParty ka poora naam likhiye, jaise: details of " + (close[0] ?? "Ramesh Traders"),
      false,
    );
    return true;
  }
  if (options.early) {
    // Before the money flow: only a date-wise list of every entry ("11 dec ki entries", "1-15 dec ka hisab").
    if (!period || asksMoney || asksKind || asksOutstanding || !question) {
      return false;
    }
  }
  if (!question && !shortPartyAsk) {
    return false;
  }
  const vouchers = await prisma.voucherDraft.findMany({
    where: { clientId: client.id },
    orderBy: { voucherDate: "asc" },
    select: { id: true, status: true, createdAt: true, kind: true, voucherDate: true, voucherNumber: true, partyLedger: true, amount: true, taxable: true, cgst: true, sgst: true, igst: true },
  });
  const all = vouchers as LedgerVoucher[];
  const inRange = period ? all.filter((row) => inPeriod(row.voucherDate, period)) : all;
  const label = period ? " (" + period.label + ")" : " (ab tak)";
  const header = / \(\d{2}-\d{2}-\d{4} se \d{2}-\d{2}-\d{4}\)/;

  if (asksOutstanding && !asksSale && !asksPurchase) {
    // Outstanding is what stood on the last day of the period.
    const upto = period ? all.filter((row) => row.voucherDate <= period.to) : all;
    const asOf = period ? " (" + periodDate(period.to) + " tak)" : " (ab tak)";
    await botReply(client, outstandingText(upto, "0000-01-01", "9999-12-31").replace(header, asOf).replace(FOOTER, ""), false);
    return true;
  }
  if (asksSale || asksPurchase || RECEIPT.test(text) || PAYMENT.test(text)) {
    const kinds = [asksSale ? "SALES" : "", asksPurchase ? "PURCHASE" : "", RECEIPT.test(text) ? "RECEIPT" : "", PAYMENT.test(text) ? "PAYMENT" : ""].filter(Boolean);
    const parts: string[] = [];
    if (asksSale) parts.push(summaryText("sales", inRange, "0000-01-01", "9999-12-31").replace(header, label).replace(FOOTER, ""));
    if (asksPurchase) parts.push(summaryText("purchases", inRange, "0000-01-01", "9999-12-31").replace(header, label).replace(FOOTER, ""));
    for (const kind of ["RECEIPT", "PAYMENT"]) {
      if (!kinds.includes(kind)) continue;
      const list = inRange.filter((row) => row.kind === kind);
      const total = list.reduce((sum, row) => sum + num(row.amount), 0);
      parts.push("*" + (kind === "RECEIPT" ? "Total receipt" : "Total payment") + "*" + label + ": " + money(total) + " (" + list.length + " entries)");
    }
    if (period) {
      // The asked dates: show the entries themselves, not only totals.
      parts.push(entriesText(all, [], period, kinds));
    }
    await botReply(client, parts.join("\n\n"), false);
    return true;
  }
  if (period && !asksMoney) {
    const moneyRows = await prisma.moneyEntry.findMany({
      where: { clientId: client.id, entryDate: { gte: period.from, lte: period.to } },
      orderBy: [{ entryDate: "asc" }, { createdAt: "asc" }],
      select: { type: true, amount: true, category: true, entryDate: true, party: true, mode: true },
    });
    const lines: MoneyLine[] = moneyRows.map((row) => ({ type: row.type, amount: Number(row.amount), category: row.category, entryDate: row.entryDate, party: row.party, mode: row.mode }));
    await botReply(client, entriesText(all, lines, period), false);
    return true;
  }
  return false;
}

/** Sends the GST tax invoice PDF for a saved sale or purchase, when the customer asks for it. */
export async function sendVoucherInvoice(client: Client, voucherId: string): Promise<void> {
  try {
    const invoice = await invoiceFor(voucherId);
    if (!invoice) {
      await botReply(client, "Is bill ka PDF nahi mila. Koi aur invoice number try karein.", false);
      return;
    }
    if ((invoice.kind === "SALES" || invoice.kind === "PURCHASE") && invoice.items.some((item) => !item.hsn)) {
      await botReply(client, "Invoice tabhi banega jab HSN confirm ho. Is item ka HSN code kya hai?", false);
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
      data: { workspaceId: client.workspaceId, clientId: threadOf(client), direction: "OUTBOUND", type: "DOCUMENT", body: caption, status, waMessageId: waMessageId || null, mediaFilename: filename, mediaMime: "application/pdf", mediaId: mediaId || null },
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
    where: { clientId: client.id, kind: { in: ["SALES", "PURCHASE", "PAYMENT", "RECEIPT"] }, status: { not: "CANCELLED" } },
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
    await botReply(client, "Abhi koi saved bill ya voucher nahi hai, isliye PDF nahi bhej sakta.", false);
    return;
  }
  await sendVoucherInvoice(client, target.id);
}
