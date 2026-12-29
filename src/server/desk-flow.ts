import "server-only";

import * as XLSX from "xlsx";

import { prisma } from "@/lib/db";
import { buildDoubleEntry } from "@/lib/accounting/engine";
import { isIntraState } from "@/lib/accounting/states";
import { checkLowStockAlerts, recordAuditLog } from "@/server/accounting-reports";
import { classifySelfService, selfServiceTitle, type SelfServiceKind } from "@/lib/desk/self-service";
import { fieldQuestion, nextMissingField, type IntakeDraft, type IntakeField } from "@/lib/desk/fields";
import { confirmWord, parseAnswer, parseEntry } from "@/lib/desk/parse-entry";
import type { DocItem } from "@/lib/desk/doc-extract";
import { inrPdf, reportPdf } from "@/lib/pdf/report-pdf";
import { bankText, outstandingText, summaryText } from "@/lib/desk/report-text";
import { checkGstin } from "@/lib/identity";
import { postingKey } from "@/lib/books/helpers";
import { deliverDocument } from "@/lib/whatsapp/send";
import { botMessage } from "@/lib/whatsapp/bot-messages";
import { botReply, isCollectingReplies, localizeForChat , botReplyWithButtons } from "@/server/bot-reply";
import { applyVoucherStock, offerNewItems, voucherLines } from "@/server/stock";
import { issueVoucherNumber } from "@/server/ledger/post";
import { threadOf } from "@/server/conversation";

const INTAKE_MS = 2 * 60 * 60 * 1000;

type DeskClient = NonNullable<Awaited<ReturnType<typeof loadDeskClient>>>;

async function loadDeskClient(workspaceId: string, clientId: string) {
  return prisma.client.findFirst({ where: { id: clientId, workspaceId } });
}

export async function handleClientText(workspaceId: string, clientId: string, body: string): Promise<void> {
  const client = await loadDeskClient(workspaceId, clientId);
  if (!client) {
    return;
  }
  if (await continueOpenIntake(client, body)) {
    return;
  }
  const ask = classifySelfService(body, new Date());
  if (ask) {
    await replySelfService(client, ask.kind, ask.from, ask.to);
    return;
  }
  await startEntry(client, body);
}

/** Continues an unfinished entry, if there is one. Returns true when the text was used. */
export async function continueOpenIntake(client: DeskClient, body: string): Promise<boolean> {
  await expireIntakes(client.workspaceId, client.id);
  const intake = await prisma.intake.findFirst({
    where: { clientId: threadOf(client), status: { in: ["CONFIRM", "ASKING"] }, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  if (!intake || isV2Draft(intake.parsed)) {
    return false;
  }
  await continueIntake(client, intake.id, readDraft(intake.parsed), intake.status, body);
  return true;
}

export async function cancelOpenIntake(client: DeskClient): Promise<boolean> {
  const result = await prisma.intake.updateMany({
    where: { clientId: threadOf(client), status: { in: ["CONFIRM", "ASKING"] } },
    data: { status: "CANCELLED" },
  });
  return result.count > 0;
}

/** Starts a sales or purchase entry when the text carries an amount, party, or bill number. */
export async function startEntry(client: DeskClient, body: string, options: { needAmount?: boolean } = {}): Promise<boolean> {
  const parsed = parseEntry(body);
  if (options.needAmount ? !parsed.draft.amount : !parsed.draft.amount && !parsed.draft.party && !parsed.draft.invoiceNo) {
    return false;
  }
  await beginIntake(client, body, parsed.draft);
  return true;
}

export async function sendSelfServiceReport(client: DeskClient, body: string): Promise<boolean> {
  const ask = classifySelfService(body, new Date());
  if (!ask) {
    return false;
  }
  await replySelfService(client, ask.kind, ask.from, ask.to);
  return true;
}

async function expireIntakes(workspaceId: string, clientId: string) {
  const stale = await prisma.intake.findMany({
    where: { clientId, status: { in: ["CONFIRM", "ASKING"] }, expiresAt: { lt: new Date() } },
  });
  for (const intake of stale) {
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "REVIEW" } });
    if (isV2Draft(intake.parsed)) {
      continue;
    }
    const draft = readDraft(intake.parsed);
    if (draft.party || draft.amount) {
      await prisma.voucherDraft.create({
        data: {
          workspaceId,
          clientId,
          kind: draft.kind || "SALES",
          voucherDate: draft.date || new Date().toISOString().slice(0, 10),
          voucherNumber: draft.invoiceNo || `PEND-${intake.id.slice(-4).toUpperCase()}`,
          partyLedger: draft.party || "Pending party",
          accountLedger: draft.kind === "PURCHASE" ? "Purchase Accounts" : "Sales Accounts",
          amount: draft.amount || "0",
          source: "PASTE",
          status: "DRAFT",
          error: "details pending",
          narration: intake.raw.slice(0, 240),
        },
      });
    }
  }
}

async function beginIntake(
  client: { id: string; workspaceId: string; phone: string; name: string; summaryLanguage: "HINGLISH" | "HINDI" | "ENGLISH"; confirmPosts: boolean; gstin: string | null },
  raw: string,
  draft: IntakeDraft,
) {
  const known = await prisma.party.findFirst({
    where: { clientId: client.id, name: { equals: draft.party, mode: "insensitive" } },
  });
  if (known) {
    draft.partyKnown = true;
    draft.gstin = known.gstin || draft.gstin;
  }
  const conflict = draft.gstin && draft.gstin !== "UNREGISTERED"
    ? await prisma.party.findFirst({ where: { clientId: client.id, gstin: draft.gstin, NOT: known ? { id: known.id } : undefined } })
    : null;
  const expiresAt = new Date(Date.now() + INTAKE_MS);
  const intake = await prisma.intake.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: threadOf(client),
      raw,
      parsed: { ...draft, conflictId: conflict?.id ?? "" },
      status: "ASKING",
      expiresAt,
    },
  });
  if (conflict) {
    await reply(client, `Yeh GSTIN ${conflict.name} par pehle se hai. Update existing, Create new, ya Cancel?`);
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CONFIRM", missingField: "duplicate" } });
    return;
  }
  await advance(client, intake.id, draft);
}

async function continueIntake(
  client: { id: string; workspaceId: string; phone: string; name: string; summaryLanguage: "HINGLISH" | "HINDI" | "ENGLISH"; confirmPosts: boolean; gstin: string | null },
  intakeId: string,
  draft: IntakeDraft,
  status: string,
  body: string,
) {
  const intake = await prisma.intake.findUnique({ where: { id: intakeId } });
  const conflictId = intake ? readConflict(intake.parsed) : "";
  const word = confirmWord(body);
  if (conflictId && word === "cancel") {
    await prisma.intake.update({ where: { id: intakeId }, data: { status: "CANCELLED" } });
    await reply(client, "Theek hai, maine yeh entry cancel kar di.");
    return;
  }
  if (conflictId && word === "update") {
    draft.partyKnown = true;
    await prisma.intake.update({ where: { id: intakeId }, data: { parsed: { ...draft, conflictId: "" } } });
    await advance(client, intakeId, draft);
    return;
  }
  if (conflictId && (word === "new" || word === "yes")) {
    await prisma.intake.update({ where: { id: intakeId }, data: { parsed: { ...draft, conflictId: "", forceNew: true } } });
    await advance(client, intakeId, draft);
    return;
  }
  if (status === "CONFIRM") {
    if (word === "no" || word === "cancel") {
      await prisma.intake.update({ where: { id: intakeId }, data: { status: "CANCELLED" } });
      await reply(client, "Theek hai, maine yeh entry cancel kar di.");
      return;
    }
    if (word === "yes") {
      await postIntake(client, intakeId, draft);
      return;
    }
  }
  const field = (await prisma.intake.findUnique({ where: { id: intakeId } }))?.missingField as IntakeField | "";
  if (field) {
    const value = parseAnswer(field, body);
    if (field === "gstin" && value && value !== "UNREGISTERED" && !checkGstin(value).ok) {
      await reply(client, checkGstin(value).ok ? "" : (checkGstin(value) as { reason: string }).reason);
      return;
    }
    const next = { ...draft, [field]: value } as IntakeDraft;
    if (field === "gstin" && value && value !== "UNREGISTERED") {
      const checked = checkGstin(value);
      if (!checked.ok) {
        await reply(client, checked.reason);
        return;
      }
    }
    await advance(client, intakeId, next);
  }
}

async function advance(
  client: { id: string; workspaceId: string; phone: string; name: string; summaryLanguage: "HINGLISH" | "HINDI" | "ENGLISH"; confirmPosts: boolean },
  intakeId: string,
  draft: IntakeDraft,
) {
  const missing = nextMissingField(draft);
  if (missing) {
    await prisma.intake.update({
      where: { id: intakeId },
      data: { parsed: draft, status: "ASKING", missingField: missing, expiresAt: new Date(Date.now() + INTAKE_MS) },
    });
    await reply(client, fieldQuestion(missing, client.summaryLanguage));
    return;
  }
  if (client.confirmPosts) {
    await prisma.intake.update({
      where: { id: intakeId },
      data: { parsed: draft, status: "CONFIRM", missingField: "", expiresAt: new Date(Date.now() + INTAKE_MS) },
    });
    await reply(client, `${preview(draft)}\nHaan bhejo to save kar doon, Nahi to cancel.`);
    return;
  }
  await postIntake(client, intakeId, draft);
}

export async function postIntake(
  client: { id: string; workspaceId: string; phone: string; name: string; gstin?: string | null; businessState?: string | null },
  intakeId: string,
  draft: IntakeDraft,
  exact?: { taxable: string; tax: string },
  options: { quiet?: boolean; items?: DocItem[]; raw?: string; stockNotes?: string[]; settle?: { amount: number; mode: string }; partyState?: string; waMessageId?: string; reference?: string; fixedAssetLedger?: string; skipStock?: boolean } = {},
): Promise<"saved" | "duplicate"> {
  const kind = draft.kind || "SALES";
  const rate = Number(draft.gstRate || "0");
  const total = Number(draft.amount || "0");
  const taxable = exact?.taxable ?? (rate > 0 ? (total / (1 + rate / 100)).toFixed(2) : draft.amount);
  const tax = exact?.tax ?? (total - Number(taxable || "0")).toFixed(2);
  // CGST + SGST inside one state, IGST across states. An unregistered party or an unknown state counts as local.
  const ownState = client.gstin || client.businessState || "";
  const partyState = (draft.gstin && draft.gstin !== "UNREGISTERED" ? draft.gstin : "") || options.partyState || "";
  const sameState = isIntraState(ownState, partyState);
  const cgst = sameState ? (Number(tax) / 2).toFixed(2) : "";
  const sgst = sameState ? (Number(tax) - Number(cgst)).toFixed(2) : "";
  const igst = sameState ? "" : tax;
  const dedupeKey = postingKey([draft.invoiceNo, draft.date, draft.party, draft.amount]);
  const existing = await prisma.voucherDraft.findFirst({ where: { workspaceId: client.workspaceId, dedupeKey } });
  if (existing && (existing.status === "PUSHED" || existing.status === "QUEUED")) {
    if (!options.quiet) {
      await prisma.intake.update({ where: { id: intakeId }, data: { status: "POSTED", parsed: draft } });
      await reply(client, `Yeh bill pehle se books me saved hai: ${existing.voucherNumber}.`);
    }
    return "duplicate";
  }
  const modeKey = /cash/i.test(draft.payment || "") ? "cash" : /bank|upi/i.test(draft.payment || "") ? "bank" : "credit";
  const assetLedger = kind === "PURCHASE" ? options.fixedAssetLedger || "" : "";
  const doubleEntry = buildDoubleEntry({
    kind: kind === "PURCHASE" ? "PURCHASE" : "SALES",
    ...(assetLedger ? { assetLedger } : {}),
    party: draft.party || "Cash",
    amount: Number(taxable || total || 0),
    gstRate: rate,
    inclusive: false,
    mode: modeKey,
    businessState: ownState,
    partyState,
  });
  const voucher = existing
    ? await prisma.voucherDraft.update({ where: { id: existing.id }, data: { status: "PUSHED", error: null, source: "PASTE", ledgerEntries: doubleEntry.entries, ...(assetLedger ? { accountLedger: assetLedger } : {}) } })
    : await prisma.voucherDraft.create({
        data: {
          workspaceId: client.workspaceId,
          clientId: client.id,
          kind,
          voucherDate: draft.date,
          voucherNumber: draft.invoiceNo,
          partyLedger: draft.party,
          accountLedger: kind === "PURCHASE" ? assetLedger || "Purchase Accounts" : "Sales Accounts",
          amount: draft.amount,
          taxable,
          cgst,
          sgst,
          igst: igst === "0.00" ? "" : igst,
          gstin: draft.gstin === "UNREGISTERED" ? "" : draft.gstin,
          reference: options.reference || "",
          waMessageId: options.waMessageId || null,
          ledgerEntries: doubleEntry.entries,
          source: "PASTE",
          dedupeKey,
          status: "PUSHED",
          narration: "Saved by " + client.name,
          lines: { create: voucherLines(options.items, { description: draft.party, amount: taxable, gstRate: draft.gstRate }) },
        },
      });
  await recordAuditLog({
    workspaceId: client.workspaceId,
    clientId: client.id,
    actor: client.name || client.phone,
    action: "CREATE_" + kind,
    voucherId: voucher.id,
    voucherNumber: voucher.voucherNumber,
    waMessageId: options.waMessageId || null,
    rawMessage: options.raw || "",
    payload: { amount: draft.amount, taxable, cgst, sgst, igst, party: draft.party, entries: doubleEntry.entries },
  });
  if (draft.party && !/^cash$/i.test(draft.party.trim())) {
    const duplicate = await prisma.party.findFirst({ where: { clientId: client.id, name: { equals: draft.party, mode: "insensitive" } } });
    if (!duplicate) {
      await prisma.party.create({
        data: {
          workspaceId: client.workspaceId,
          clientId: client.id,
          name: draft.party,
          gstin: draft.gstin === "UNREGISTERED" ? "" : draft.gstin,
          state: draft.gstin.length >= 2 ? draft.gstin.slice(0, 2) : "",
        },
      });
    }
  }
  await prisma.syncLog.create({
    data: { workspaceId: client.workspaceId, clientId: client.id, voucherId: voucher.id, status: "SAVED", message: "Voucher saved." },
  });
  // Fixed asset (business use) purchases never touch Stock / Inventory and never offer to add items to stock.
  const stock = existing || assetLedger || options.skipStock ? { note: "", unmatched: [] } : await applyVoucherStock(client, voucher, { items: options.items, raw: options.raw });
  const settled = options.settle && options.settle.amount > 0 ? await settleBill(client, voucher, options.settle, options.raw ?? "") : null;
  if (options.quiet) {
    if (stock.note) options.stockNotes?.push(stock.note.trim());
    return "saved";
  }
  await prisma.intake.update({ where: { id: intakeId }, data: { status: "POSTED", parsed: draft } });
  const ask = stock.unmatched.length ? await offerNewItems(client, voucher, stock.unmatched) : "";
  const label = kind === "PURCHASE" ? "Purchase" : "Sale";
  const rupees = (value: number) => "₹" + value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const settledNote = settled && settled.amount > 0
    ? "\n" + (kind === "PURCHASE" ? "Paid" : "Received") + " " + rupees(settled.amount) + " (" + settled.number + ", " + settled.mode + ") · Baaki " + rupees(Math.max(0, Number(draft.amount || 0) - settled.total)) + "."
    : "";
  const lowAlerts = kind === "SALES" && stock.note ? await checkLowStockAlerts(client.id) : [];
  const alertNote = lowAlerts.length ? "\n" + lowAlerts.join("\n") : "";
  const flowNote = assetLedger
    ? "\n🏢 Fixed Asset (Business Use, not resale stock) — " + assetLedger + " mein darj, stock mein nahi." + (/credit/i.test(draft.payment || "") ? " Udhaar: supplier ko dena badha, cash abhi nahi gaya." : "")
    : kind === "SALES" && /credit/i.test(draft.payment || "")
      ? "\n💰 Udhaar sale: customer se lena badha, cash tab aayega jab receipt likhi jayegi."
      : kind === "PURCHASE" && /credit/i.test(draft.payment || "")
        ? "\n💰 Udhaar purchase: supplier ko dena badha, cash tab jayega jab payment likha jayega."
        : "";
  const itemSummary = options.items?.length
    ? "\nItems: " + options.items.slice(0, 5).map((it) => it.name + (it.modelName ? " (" + it.modelName + ")" : "") + (it.qty ? " " + it.qty + (it.unit ? " " + it.unit : "") : "") + (it.rate ? " × " + rupees(it.rate) : "")).join(", ")
    : "";
  const savedMsg = botMessage(
    "✅ *" + label + " save ho gaya*",
    "Party: " + draft.party,
    "Amount: ₹" + Number(draft.amount || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 }),
    "No.: " + voucher.voucherNumber + itemSummary.replace(/^\n/, ""),
    settledNote.trim() || null,
    flowNote.trim() || null,
    stock.note?.trim() || null,
    alertNote.trim() || null,
  ) + ask + "\n\n_PDF ke liye button dabayein ya 'pdf bhejo' likhiye._";
  await botReplyWithButtons(client, savedMsg, [{ id: "send_pdf:" + voucher.id, title: "📄 PDF Bhejo" }], { important: true });
  return "saved";
}

/**
 * Money taken at bill time ("2 lakh ka bill, 1 lakh mila"): a receipt for a sale, a payment for a purchase,
 * tied to the bill so the invoice shows it as received and the party balance drops by it.
 */
async function settleBill(
  client: { id: string; workspaceId: string },
  bill: { id: string; kind: string; voucherNumber: string; voucherDate: string; partyLedger: string; amount: string },
  settle: { amount: number; mode: string },
  raw: string,
): Promise<{ amount: number; number: string; mode: string; total: number }> {
  const kind = bill.kind === "PURCHASE" ? "PAYMENT" : "RECEIPT";
  const earlier = await prisma.voucherDraft.findMany({ where: { clientId: client.id, billId: bill.id }, select: { amount: true } });
  const already = earlier.reduce((sum, row) => sum + (Number(row.amount) || 0), 0);
  const room = Math.max(0, Math.round((Number(bill.amount || 0) - already) * 100) / 100);
  const amount = Math.min(Math.round(settle.amount * 100) / 100, room);
  const mode = settle.mode === "Bank" ? "Bank" : "Cash";
  if (amount <= 0) {
    return { amount: 0, number: "", mode, total: already };
  }
  const number = await issueVoucherNumber(client.id, kind, kind === "PAYMENT" ? "PMT-" : "RCT-");
  const label = kind === "PAYMENT" ? "Payment" : "Receipt";
  await prisma.voucherDraft.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: client.id,
      kind,
      voucherDate: bill.voucherDate,
      voucherNumber: number,
      partyLedger: bill.partyLedger,
      accountLedger: mode,
      amount: amount.toFixed(2),
      taxable: amount.toFixed(2),
      source: "WHATSAPP",
      status: "DRAFT",
      billId: bill.id,
      narration: ("Against " + bill.voucherNumber + " (taken at bill time). " + raw).slice(0, 240),
      lines: { create: [{ description: label + " against " + bill.voucherNumber + " " + (kind === "PAYMENT" ? "to " : "from ") + bill.partyLedger, amount: amount.toFixed(2) }] },
    },
  });
  return { amount, number, mode, total: already + amount };
}

async function replySelfService(
  client: { id: string; workspaceId: string; phone: string; name: string; gstin: string | null; summaryLanguage: "HINGLISH" | "HINDI" | "ENGLISH" },
  kind: SelfServiceKind,
  from: string,
  to: string,
) {
  const vouchers = await prisma.voucherDraft.findMany({
    where: { clientId: client.id, voucherDate: { gte: from, lte: to } },
    orderBy: { voucherDate: "asc" },
  });
  const bank = kind === "bank"
    ? await prisma.bankTransaction.findMany({ where: { clientId: client.id, postedOn: { gte: from, lte: to } } })
    : [];
  const rows = kind === "bank"
    ? bank.map((txn) => [txn.postedOn, txn.narration, txn.debit, txn.credit])
    : vouchers
        .filter((voucher) => kind === "sales" ? voucher.kind === "SALES" : kind === "purchases" ? voucher.kind === "PURCHASE" : true)
        .map((voucher) => [voucher.voucherDate, voucher.voucherNumber, voucher.partyLedger, voucher.kind, voucher.amount, voucher.cgst, voucher.sgst, voucher.igst]);
  const title = selfServiceTitle(kind, client.summaryLanguage);
  const periodVouchers = vouchers.filter((voucher) => kind === "sales" ? voucher.kind === "SALES" : kind === "purchases" ? voucher.kind === "PURCHASE" : kind === "gst" ? voucher.kind === "SALES" || voucher.kind === "PURCHASE" : true);
  const text = kind === "bank"
    ? bankText(bank, from, to)
    : kind === "outstanding"
      ? outstandingText(periodVouchers, from, to)
      : summaryText(kind, periodVouchers, from, to);
  if (isCollectingReplies()) {
    await botReply(client, text);
    return;
  }
  await botReply(client, text);
  const sheet = XLSX.utils.aoa_to_sheet([["Date", "Number", "Party", "Type", "Amount", "CGST", "SGST", "IGST"], ...rows]);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, "Summary");
  const xlsx = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
  const pdf = summaryReportPdf(client, kind, from, to, vouchers, bank);
  const caption = localizeForChat(threadOf(client), text);
  await deliverDocument(client.phone, `${kind}-${from}.pdf`, caption, pdf);
  await storeFile(client.workspaceId, threadOf(client), `${kind}-${from}.pdf`, "application/pdf", pdf, caption);
  await storeFile(client.workspaceId, threadOf(client), `${kind}-${from}.xlsx`, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsx, `${title} workbook`);
}

async function storeFile(workspaceId: string, clientId: string, filename: string, mime: string, bytes: Buffer, body: string) {
  const message = await prisma.message.create({
    data: {
      workspaceId,
      clientId,
      direction: "OUTBOUND",
      type: "DOCUMENT",
      body,
      status: "MOCK",
      mediaFilename: filename,
      mediaMime: mime,
    },
  });
  await prisma.outboundFile.create({
    data: { messageId: message.id, filename, mime, bytes: new Uint8Array(bytes) },
  });
  await prisma.message.update({ where: { id: message.id }, data: { mediaId: message.id } });
}

function preview(draft: IntakeDraft): string {
  return `Party: ${draft.party}\nDate: ${draft.date}\nAmount: ${draft.amount}\nGST ${draft.gstRate}%\nInvoice: ${draft.invoiceNo}\n${draft.kind} · ${draft.payment}`;
}

function readDraft(value: unknown): IntakeDraft {
  const record = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return {
    party: stringOf(record.party),
    gstin: stringOf(record.gstin),
    partyKnown: record.partyKnown === true,
    date: stringOf(record.date),
    amount: stringOf(record.amount),
    gstRate: stringOf(record.gstRate),
    invoiceNo: stringOf(record.invoiceNo),
    kind: record.kind === "PURCHASE" ? "PURCHASE" : record.kind === "SALES" ? "SALES" : "",
    payment: stringOf(record.payment),
  };
}

function isV2Draft(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && (value as { v?: unknown }).v === 2);
}

function readConflict(value: unknown): string {
  if (!value || typeof value !== "object" || !("conflictId" in value)) {
    return "";
  }
  return typeof value.conflictId === "string" ? value.conflictId : "";
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

async function reply(client: { id: string; workspaceId: string; phone: string }, body: string) {
  await botReply(client, body);
}


type ReportVoucher = { kind: string; voucherDate: string; voucherNumber: string; partyLedger: string; amount: string; taxable: string; cgst: string; sgst: string; igst: string };

/** Summary PDF in the Practiq style: KPI cards, bordered table, party-wise outstanding. */
function summaryReportPdf(
  client: { name: string; gstin: string | null; summaryLanguage: "HINGLISH" | "HINDI" | "ENGLISH" },
  kind: SelfServiceKind,
  from: string,
  to: string,
  vouchers: ReportVoucher[],
  bank: { postedOn: string; narration: string; debit: string; credit: string }[],
): Buffer {
  const amt = (value: number | string) => inrPdf(value).replace(/^Rs\. /, "");
  const num = (value: unknown) => Number(String(value ?? "").replace(/,/g, "")) || 0;
  const gstOf = (v: ReportVoucher) => num(v.cgst) + num(v.sgst) + num(v.igst);
  const period = "Period: " + from + " to " + to;
  const title = selfServiceTitle(kind, "ENGLISH");
  if (kind === "bank") {
    const debit = bank.reduce((sum, t) => sum + num(t.debit), 0);
    const credit = bank.reduce((sum, t) => sum + num(t.credit), 0);
    return reportPdf({
      firm: client.name, gstin: client.gstin ?? "", title: "Bank Statement", period,
      kpis: [{ label: "Money out", value: inrPdf(debit) }, { label: "Money in", value: inrPdf(credit) }, { label: "Entries", value: String(bank.length) }],
      columns: [{ label: "Date", width: 70, mono: true }, { label: "Narration", width: 250 }, { label: "Debit", width: 100, align: "right" }, { label: "Credit", width: 100, align: "right" }],
      rows: bank.map((t) => [t.postedOn, t.narration, num(t.debit) ? amt(t.debit) : "-", num(t.credit) ? amt(t.credit) : "-"]),
      totals: ["", "Total", amt(debit), amt(credit)],
      note: "Only your own books.",
    });
  }
  if (kind === "outstanding") {
    const byParty = new Map<string, { sales: number; receipts: number; purchases: number; payments: number }>();
    for (const v of vouchers) {
      const key = v.partyLedger || "Unknown";
      const item = byParty.get(key) ?? { sales: 0, receipts: 0, purchases: 0, payments: 0 };
      if (v.kind === "SALES") item.sales += num(v.amount);
      if (v.kind === "RECEIPT") item.receipts += num(v.amount);
      if (v.kind === "PURCHASE") item.purchases += num(v.amount);
      if (v.kind === "PAYMENT") item.payments += num(v.amount);
      byParty.set(key, item);
    }
    const receivable: string[][] = [];
    const payable: string[][] = [];
    let totalR = 0;
    let totalP = 0;
    for (const [name, item] of [...byParty].sort((a, b) => a[0].localeCompare(b[0]))) {
      const r = item.sales - item.receipts;
      const p = item.purchases - item.payments;
      if (item.sales || item.receipts) {
        receivable.push([name, amt(item.sales), amt(item.receipts), r < 0 ? "Advance " + amt(-r) : amt(r)]);
        if (r > 0) totalR += r;
      }
      if (item.purchases || item.payments) {
        payable.push([name, amt(item.purchases), amt(item.payments), p < 0 ? "Advance " + amt(-p) : amt(p)]);
        if (p > 0) totalP += p;
      }
    }
    const cols = (third: string) => [{ label: "Party", width: 220 }, { label: third, width: 100, align: "right" as const }, { label: third === "Sales" ? "Received" : "Paid", width: 100, align: "right" as const }, { label: "Balance", width: 110, align: "right" as const }];
    return reportPdf({
      firm: client.name, gstin: client.gstin ?? "", title: "Outstanding", period,
      kpis: [{ label: "To receive (customers)", value: inrPdf(totalR), note: receivable.length + " parties" }, { label: "To pay (suppliers)", value: inrPdf(totalP), note: payable.length + " parties" }],
      columns: cols("Sales"), rows: receivable, totals: ["Total to receive", "", "", amt(totalR)],
      sections: [{ title: "To pay (suppliers)", columns: cols("Purchases"), rows: payable, totals: ["Total to pay", "", "", amt(totalP)] }],
      note: "Balance = bills minus payments/receipts recorded in your books. Only your own books.",
    });
  }
  const list = vouchers.filter((v) => kind === "sales" ? v.kind === "SALES" : kind === "purchases" ? v.kind === "PURCHASE" : true);
  const taxable = list.reduce((sum, v) => sum + (num(v.taxable) || num(v.amount) - gstOf(v)), 0);
  const gst = list.reduce((sum, v) => sum + gstOf(v), 0);
  const grand = list.reduce((sum, v) => sum + num(v.amount), 0);
  const label = (k: string) => k === "SALES" ? "Sale" : k === "PURCHASE" ? "Purchase" : k === "RECEIPT" ? "Receipt" : k === "PAYMENT" ? "Payment" : k;
  return reportPdf({
    firm: client.name, gstin: client.gstin ?? "", title, period,
    kpis: [
      { label: "Taxable value", value: inrPdf(taxable) },
      { label: "GST", value: inrPdf(gst) },
      { label: "Grand total", value: inrPdf(grand), note: list.length + (list.length === 1 ? " entry" : " entries") },
    ],
    columns: [
      { label: "Date", width: 64, mono: true }, { label: "Number", width: 58, mono: true }, { label: "Party", width: 118 }, { label: "Type", width: 50 },
      { label: "Taxable", width: 74, align: "right" }, { label: "CGST", width: 60, align: "right" }, { label: "SGST", width: 60, align: "right" }, { label: "IGST", width: 56, align: "right" }, { label: "Amount", width: 78, align: "right" },
    ],
    rows: list.map((v) => [v.voucherDate, v.voucherNumber, v.partyLedger, label(v.kind), amt(num(v.taxable) || num(v.amount) - gstOf(v)), num(v.cgst) ? amt(v.cgst) : "-", num(v.sgst) ? amt(v.sgst) : "-", num(v.igst) ? amt(v.igst) : "-", amt(v.amount)]),
    totals: ["", "", "Total", "", amt(taxable), "", "", "", amt(grand)],
    note: "Only your own books.",
  });
}
