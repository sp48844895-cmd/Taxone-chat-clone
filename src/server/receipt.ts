import "server-only";

import { createHash } from "crypto";

import { MessageStatus, MessageType, type VoucherKind } from "@prisma/client";

import { prisma } from "@/lib/db";
import { invoicePdf, type InvoiceDocument } from "@/lib/pdf/invoice";
import { taxInvoicePdf } from "@/lib/pdf/tax-invoice";
import { invoiceFor } from "@/server/invoice";
import { findForeignIdentifiers } from "@/lib/tally/mapping";
import {
  displayDate,
  postingSummary,
  templateDetails,
  voucherTypeLabel,
  type CreatedMaster,
  type NamedNote,
  type PostedBill,
  type SummaryLanguage,
} from "@/lib/tally/summary";
import { serviceWindowOpen } from "@/lib/whatsapp/window";
import { deliverDocument, deliverTemplate, uploadPdf, WhatsAppApiError } from "@/lib/whatsapp/send";

const TEMPLATES: Record<SummaryLanguage, { name: string; language: string }> = {
  HINGLISH: { name: "tally_posted_hinglish", language: "en" },
  HINDI: { name: "tally_posted_hindi", language: "hi" },
  ENGLISH: { name: "tally_posted_english", language: "en" },
};

export async function notifyPostedJob(workspaceId: string, jobId: string): Promise<void> {
  const job = await prisma.tallyJob.findFirst({ where: { id: jobId, workspaceId } });
  if (!job || job.type !== "PUSH_VOUCHERS" || !job.clientId) {
    return;
  }
  const client = await prisma.client.findFirst({ where: { id: job.clientId, workspaceId } });
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!client || !workspace || !client.phone) {
    return;
  }
  const payload = readObject(job.payload);
  const result = readObject(job.result);
  const vouchers = readVouchers(payload);
  const outcomes = readOutcomes(result);
  const created = await createdMasters(payload, result);
  const drafts = await prisma.voucherDraft.findMany({ where: { id: { in: vouchers.map((item) => item.id) }, workspaceId } });
  const draftById = new Map(drafts.map((draft) => [draft.id, draft]));
  const gstinByDraft = await gstinsForDrafts(drafts.map((draft) => draft.id));
  const review = await reviewNotes(payload, vouchers.map((item) => item.id));
  const skipped = outcomes.filter((item) => item.ok && item.duplicate).map((item) => ({ label: labelFor(item.id, vouchers, draftById) }));
  const rejected = outcomes.filter((item) => !item.ok).map((item) => ({ label: labelFor(item.id, vouchers, draftById) }));
  const posted = outcomes.filter((item) => item.ok && !item.duplicate);
  if (posted.length === 0 && created.length === 0 && skipped.length === 0 && rejected.length === 0) {
    return;
  }
  const others = await prisma.client.findMany({
    where: { workspaceId, NOT: { id: client.id } },
    select: { phone: true, gstin: true },
  });
  const language = client.summaryLanguage;
  if (posted.length === 0) {
    await sendNotice({
      workspaceId,
      jobId,
      voucherKey: "status",
      client,
      language,
      bill: null,
      created,
      skipped,
      review,
      rejected,
      pdf: null,
      others,
    });
    return;
  }
  for (const outcome of posted) {
    const source = vouchers.find((item) => item.id === outcome.id);
    const draft = draftById.get(outcome.id);
    if (!source || !draft) {
      continue;
    }
    const bill = toBill(source, draft, gstinByDraft.get(draft.id) ?? "");
    const invoice = draft.kind === "SALES" || draft.kind === "PURCHASE" ? await invoiceFor(draft.id) : null;
    const pdf = invoice ? taxInvoicePdf(invoice) : invoicePdf(toDocument(workspace.name, readString(payload, "companyName"), bill, source));
    await sendNotice({
      workspaceId,
      jobId,
      voucherKey: draft.id,
      client,
      language,
      bill,
      created,
      skipped,
      review,
      rejected,
      pdf: { filename: `${safeFilename(bill.number)}.pdf`, bytes: pdf },
      others,
    });
  }
}

async function sendNotice(input: {
  workspaceId: string;
  jobId: string;
  voucherKey: string;
  client: { id: string; phone: string; name: string; gstin: string | null };
  language: SummaryLanguage;
  bill: PostedBill | null;
  created: CreatedMaster[];
  skipped: NamedNote[];
  review: NamedNote[];
  rejected: NamedNote[];
  pdf: { filename: string; bytes: Buffer } | null;
  others: { phone: string; gstin: string | null }[];
}) {
  const existing = await prisma.postingNotice.findUnique({
    where: { jobId_voucherKey: { jobId: input.jobId, voucherKey: input.voucherKey } },
  });
  if (existing) {
    return;
  }
  const summaryInput = {
    language: input.language,
    bill: input.bill,
    created: input.created,
    skipped: input.skipped,
    review: input.review,
    rejected: input.rejected,
  };
  const summary = redact(postingSummary(summaryInput), input.client, input.bill?.gstin ?? "", input.others);
  if (!summary.trim() || leaks(summary, input.client, input.bill?.gstin ?? "", input.others)) {
    return;
  }
  const pdf = input.pdf ?? { filename: "tally-update.pdf", bytes: invoicePdf(statusDocument(summary)) };
  const lastInbound = await prisma.message.findFirst({
    where: { clientId: input.client.id, direction: "INBOUND" },
    orderBy: { createdAt: "desc" },
  });
  const open = serviceWindowOpen(lastInbound?.createdAt ?? null, Date.now());
  const template = TEMPLATES[input.language];
  const useTemplate = !open;
  const queued = await prisma.message.create({
    data: {
      workspaceId: input.workspaceId,
      clientId: input.client.id,
      direction: "OUTBOUND",
      type: useTemplate ? MessageType.TEMPLATE : MessageType.DOCUMENT,
      body: summary,
      templateName: useTemplate ? template.name : null,
      status: MessageStatus.QUEUED,
      mediaFilename: pdf.filename,
      mediaMime: "application/pdf",
    },
  });
  await prisma.outboundFile.create({
    data: { messageId: queued.id, filename: pdf.filename, mime: "application/pdf", bytes: new Uint8Array(pdf.bytes) },
  });
  await prisma.message.update({
    where: { id: queued.id },
    data: { mediaSha256: createHash("sha256").update(pdf.bytes).digest("hex"), mediaId: queued.id },
  });
  try {
    await prisma.postingNotice.create({
      data: { jobId: input.jobId, voucherKey: input.voucherKey, messageId: queued.id },
    });
  } catch (error) {
    if (isUnique(error)) {
      await prisma.message.delete({ where: { id: queued.id } });
      return;
    }
    throw error;
  }
  await prisma.client.update({ where: { id: input.client.id }, data: { lastMessageAt: queued.createdAt } });
  try {
    const delivered = useTemplate
      ? await sendTemplate(input.workspaceId, input.client.phone, input.language, summaryInput, pdf)
      : await deliverDocument(input.client.phone, pdf.filename, summary, pdf.bytes);
    await prisma.message.update({
      where: { id: queued.id },
      data: { waMessageId: delivered.waMessageId, status: delivered.status, error: null },
    });
  } catch (error) {
    const message = error instanceof WhatsAppApiError ? error.message : "The Tally receipt could not be sent on WhatsApp.";
    await prisma.message.update({ where: { id: queued.id }, data: { status: MessageStatus.FAILED, error: message } });
  }
}

async function sendTemplate(
  workspaceId: string,
  phone: string,
  language: SummaryLanguage,
  summaryInput: Parameters<typeof postingSummary>[0],
  pdf: { filename: string; bytes: Buffer },
) {
  const spec = TEMPLATES[language];
  const template = await prisma.template.findFirst({
    where: { workspaceId, name: spec.name, language: spec.language, status: "APPROVED" },
  });
  if (!template) {
    throw new WhatsAppApiError(`Approved template ${spec.name} is not on this desk.`);
  }
  const bill = summaryInput.bill;
  const parameters = [
    bill?.number || "—",
    bill ? displayDate(bill.date) : "—",
    bill?.party || "—",
    bill?.total || "—",
    templateDetails(summaryInput) || "—",
  ];
  const document = { id: await uploadPdf(pdf.filename, pdf.bytes), filename: pdf.filename };
  return deliverTemplate(phone, spec.name, spec.language, parameters, document);
}

function statusDocument(summary: string): InvoiceDocument {
  return {
    firm: "Practiq",
    company: "",
    title: "TALLY UPDATE",
    number: "—",
    date: "",
    party: "",
    gstin: "",
    lines: [{ description: summary.slice(0, 100), hsn: "", quantity: "", amount: "" }],
    taxes: [],
    total: "",
    narration: "",
  };
}

function toBill(
  source: PayloadVoucher,
  draft: { voucherDate: string; voucherNumber: string; partyLedger: string; amount: string; kind: VoucherKind },
  gstin: string,
): PostedBill {
  return {
    number: draft.voucherNumber || source.number,
    date: draft.voucherDate || source.date,
    party: draft.partyLedger || source.partyLedger,
    gstin,
    kind: draft.kind,
    taxable: source.taxable || "",
    taxes: source.taxes,
    total: draft.amount || source.amount,
  };
}

function toDocument(firm: string, company: string, bill: PostedBill, source: PayloadVoucher): InvoiceDocument {
  const inventory = source.inventory;
  const lines = inventory
    ? [{ description: inventory.name, hsn: source.hsn, quantity: `${inventory.quantity} ${inventory.unit}`.trim(), amount: inventory.amount || bill.taxable || bill.total }]
    : [{ description: source.accountLedger || voucherTypeLabel(bill.kind), hsn: source.hsn, quantity: "", amount: bill.taxable || bill.total }];
  return {
    firm,
    company,
    title: `${voucherTypeLabel(bill.kind).toUpperCase()} VOUCHER`,
    number: bill.number,
    date: displayDate(bill.date),
    party: bill.party,
    gstin: bill.gstin,
    lines,
    taxes: bill.taxes,
    total: bill.total,
    narration: source.narration,
  };
}

async function gstinsForDrafts(draftIds: string[]): Promise<Map<string, string>> {
  const rows = await prisma.registerRow.findMany({ where: { voucherDraftId: { in: draftIds } } });
  return new Map(rows.filter((row) => row.gstin).map((row) => [row.voucherDraftId ?? "", row.gstin]));
}

async function reviewNotes(payload: Record<string, unknown> | null, voucherIds: string[]): Promise<NamedNote[]> {
  const notes: NamedNote[] = [];
  const rowIds = readStringArray(readObject(payload), "registerRowIds");
  if (rowIds.length > 0) {
    const known = await prisma.registerRow.findMany({ where: { id: { in: rowIds } }, select: { importId: true } });
    const importIds = [...new Set(known.map((row) => row.importId))];
    const pending = await prisma.registerRow.findMany({ where: { importId: { in: importIds }, status: "PENDING" } });
    for (const row of pending) {
      notes.push({ label: `${row.invoiceNo || row.party} (${Math.round(row.confidence * 100)}%)` });
    }
  }
  const txns = await prisma.bankTransaction.findMany({ where: { voucherDraftId: { in: voucherIds } }, select: { statementId: true } });
  const statementIds = [...new Set(txns.map((txn) => txn.statementId))];
  if (statementIds.length > 0) {
    const pending = await prisma.bankTransaction.findMany({ where: { statementId: { in: statementIds }, status: "PENDING" } });
    for (const txn of pending) {
      notes.push({ label: `${txn.narration.slice(0, 40)} (${Math.round(txn.confidence * 100)}%)` });
    }
  }
  return notes;
}

async function createdMasters(payload: Record<string, unknown> | null, result: Record<string, unknown> | null): Promise<CreatedMaster[]> {
  const parents = new Map(readLedgers(payload).map((ledger) => [ledger.name.toLowerCase(), ledger.parent]));
  return readCreated(result).map((item) => ({
    kind: item.kind,
    name: item.name,
    parent: item.kind === "LEDGER" ? parents.get(item.name.toLowerCase()) ?? "" : "",
  }));
}

function labelFor(id: string, vouchers: PayloadVoucher[], drafts: Map<string, { voucherNumber: string }>): string {
  return drafts.get(id)?.voucherNumber || vouchers.find((item) => item.id === id)?.number || id.slice(-6);
}

function redact(
  text: string,
  client: { gstin: string | null },
  voucherGstin: string,
  others: { phone: string; gstin: string | null }[],
): string {
  let next = text;
  for (const other of others) {
    if (other.phone) {
      next = next.replaceAll(other.phone, "");
    }
    if (other.gstin && other.gstin !== client.gstin && other.gstin !== voucherGstin) {
      next = next.replaceAll(other.gstin, "");
    }
  }
  return next;
}

function leaks(
  text: string,
  client: { phone: string; gstin: string | null },
  voucherGstin: string,
  others: { phone: string; gstin: string | null }[],
): boolean {
  if (findForeignIdentifiers(text, others.map((other) => ({ phone: other.phone, gstin: null }))) === "phone") {
    return true;
  }
  for (const other of others) {
    if (!other.gstin || !text.includes(other.gstin)) {
      continue;
    }
    if (other.gstin !== client.gstin && other.gstin !== voucherGstin) {
      return true;
    }
  }
  return false;
}

type PayloadVoucher = {
  id: string;
  number: string;
  date: string;
  partyLedger: string;
  accountLedger: string;
  amount: string;
  taxable: string;
  taxes: { ledger: string; amount: string }[];
  narration: string;
  hsn: string;
  inventory: { name: string; unit: string; quantity: string; amount: string } | null;
};

function readVouchers(payload: Record<string, unknown> | null): PayloadVoucher[] {
  const value = payload && "vouchers" in payload ? payload.vouchers : null;
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as Record<string, unknown>;
    const id = readString(record, "id");
    if (!id) {
      return [];
    }
    const inventory = readObject(record.inventory);
    return [{
      id,
      number: readString(record, "number"),
      date: readString(record, "date"),
      partyLedger: readString(record, "partyLedger"),
      accountLedger: readString(record, "accountLedger"),
      amount: readString(record, "amount"),
      taxable: readString(record, "taxable"),
      taxes: readTaxes(record.taxes),
      narration: readString(record, "narration"),
      hsn: readString(record, "hsn"),
      inventory: inventory
        ? {
            name: readString(inventory, "name"),
            unit: readString(inventory, "unit"),
            quantity: readString(inventory, "quantity"),
            amount: readString(inventory, "amount"),
          }
        : null,
    }];
  });
}

function readOutcomes(result: Record<string, unknown> | null): { id: string; ok: boolean; duplicate: boolean }[] {
  if (!result || typeof result !== "object" || !("vouchers" in result) || !Array.isArray(result.vouchers)) {
    return [];
  }
  return result.vouchers.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as Record<string, unknown>;
    const id = readString(record, "id");
    return id ? [{ id, ok: record.ok === true, duplicate: record.duplicate === true }] : [];
  });
}

function readCreated(result: Record<string, unknown> | null): { kind: string; name: string }[] {
  if (!result || typeof result !== "object" || !("created" in result) || !Array.isArray(result.created)) {
    return [];
  }
  return result.created.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as Record<string, unknown>;
    const kind = readString(record, "kind");
    const name = readString(record, "name");
    return kind && name ? [{ kind, name }] : [];
  });
}

function readLedgers(payload: Record<string, unknown> | null): { name: string; parent: string }[] {
  if (!payload || typeof payload !== "object" || !("ledgersToCreate" in payload) || !Array.isArray(payload.ledgersToCreate)) {
    return [];
  }
  return payload.ledgersToCreate.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as Record<string, unknown>;
    const name = readString(record, "name");
    return name ? [{ name, parent: readString(record, "parent") }] : [];
  });
}

function readTaxes(value: unknown): { ledger: string; amount: string }[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") {
      return [];
    }
    const record = item as Record<string, unknown>;
    const ledger = readString(record, "ledger");
    const amount = readString(record, "amount");
    return ledger && amount ? [{ ledger, amount }] : [];
  });
}

function readStringArray(record: Record<string, unknown> | null, key: string): string[] {
  if (!record || !(key in record) || !Array.isArray(record[key])) {
    return [];
  }
  return (record[key] as unknown[]).filter((item): item is string => typeof item === "string");
}

function readObject(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function readString(record: Record<string, unknown> | null, key: string): string {
  if (!record || !(key in record) || typeof record[key] !== "string") {
    return "";
  }
  return record[key];
}

function safeFilename(number: string): string {
  const cleaned = number.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-|-$/g, "");
  return cleaned || "voucher";
}

function isUnique(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "P2002");
}
