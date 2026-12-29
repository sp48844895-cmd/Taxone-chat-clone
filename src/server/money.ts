import { buildWorkspaceAiContext } from "@/server/ai-context";
import { recordTrainingExample } from "@/server/ai-training";
import "server-only";

import * as XLSX from "xlsx";

import type { MoneyType as DbMoneyType, Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { aiEnabled, aiSettingsFromEnv, type FetchLike } from "@/lib/desk/nlu-ai";
import { parseMoneyFallbackWithAi, readMoneyEditWithAi, refineMoneyDraft } from "@/lib/money/ai";
import { allCategories, cleanCategoryName, DEFAULT_CATEGORIES, matchCategory, MONEY_MODES, normalizeMode, OTHER, suggestCategory, type MoneyType } from "@/lib/money/categories";
import { BANK_TYPES, fitDetails, readPaymentDetails } from "@/lib/money/details";
import { applyEdits, dmy, entryDate, moneyMode, readEdits, readEntry, readMoneyCommand, type MoneyDraft } from "@/lib/money/parse";
import { draftText, reportText, rowText, savedText, series, summarize, type MoneyRow } from "@/lib/money/report";
import { indiaDate } from "@/lib/desk/nlu";
import { clientScope, type Viewer } from "@/server/access";
import { botReply } from "@/server/bot-reply";
import { ChatError } from "@/server/errors";
import { isAffirmativeConfirm, isNegativeCancel } from "@/lib/desk/confirm";
import { threadOf } from "@/server/conversation";

type Target = { id: string; workspaceId: string; phone: string; name: string };

export type MoneyIntake = { v: "money"; money: true; draft: MoneyDraft; guessed: boolean; typeUnsure: boolean; attachmentId: string };

const INTAKE_MS = 2 * 60 * 60 * 1000;
const CONFIRM = /^\s*(haan|han|ha|haa|haanji|haan ji|yes|y|ok|okay|ji|confirm|kar do|karo|save|save karo|save kar do|theek hai|thik hai|done|sahi hai|sahi|correct)\s*[.!]*\s*$/i;
const CANCEL = /^\s*(cancel|nahi|nahin|nhi|no|n|ruko|stop|mat karo|rehne do|chhod do|chod do|cancel karo|(?:ye\s+|isko\s+)?(?:save\s+)?mat\s+(?:save\s+)?(?:karo|kijiye|karna|kariye)|(?:save|add)\s+mat\s+(?:karo|karna)|nahi\s+(?:karna|chahiye|rakhna)|cancel\s+kar\s+do)\s*[.!]*\s*$/i;

export function isMoneyIntake(parsed: unknown): parsed is MoneyIntake {
  return Boolean(parsed && typeof parsed === "object" && (parsed as { money?: unknown }).money === true && (parsed as { draft?: unknown }).draft);
}

async function customCategories(clientId: string): Promise<{ type: MoneyType; name: string }[]> {
  const rows = await prisma.moneyCategory.findMany({ where: { clientId }, orderBy: { name: "asc" }, select: { type: true, name: true } });
  return rows.map((row) => ({ type: row.type as MoneyType, name: row.name }));
}

function categoryLists(custom: { type: MoneyType; name: string }[]): Record<MoneyType, string[]> {
  return { INCOME: allCategories("INCOME", custom), EXPENSE: allCategories("EXPENSE", custom) };
}

function toRow(entry: { id: string; type: DbMoneyType; amount: Prisma.Decimal | number; category: string; entryDate: string; mode: string; party: string; notes: string }): MoneyRow {
  return { id: entry.id, type: entry.type as MoneyType, amount: Number(entry.amount), category: entry.category, date: entry.entryDate, mode: normalizeMode(entry.mode), party: entry.party, notes: entry.notes };
}

/** Saves a category the customer used that is not built in, so it shows up in their list. */
async function rememberCategory(target: { workspaceId: string; id: string }, type: MoneyType, name: string) {
  if (!name || DEFAULT_CATEGORIES[type].includes(name)) return;
  await prisma.moneyCategory.upsert({
    where: { clientId_type_name: { clientId: target.id, type, name } },
    create: { workspaceId: target.workspaceId, clientId: target.id, type, name },
    update: {},
  });
}

// ---------- WhatsApp ----------

/** Shows an entry and waits for haan. Replaces any entry that was waiting. */
export async function startMoneyDraft(
  client: Target,
  draft: MoneyDraft,
  options: { preface?: string; guessed?: boolean; typeUnsure?: boolean; attachmentId?: string; raw?: string } = {},
): Promise<void> {
  const open = await prisma.intake.findMany({ where: { clientId: threadOf(client), status: { in: ["CONFIRM", "ASKING"] } }, select: { id: true, parsed: true } });
  for (const item of open) {
    if (isMoneyIntake(item.parsed) && item.parsed.attachmentId && item.parsed.attachmentId !== options.attachmentId) {
      await prisma.moneyAttachment.deleteMany({ where: { id: item.parsed.attachmentId, entry: null } });
    }
  }
  await prisma.intake.updateMany({ where: { clientId: threadOf(client), status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "CANCELLED" } });
  const parsed: MoneyIntake = { v: "money", money: true, draft, guessed: Boolean(options.guessed), typeUnsure: Boolean(options.typeUnsure), attachmentId: options.attachmentId ?? "" };
  await prisma.intake.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: threadOf(client),
      raw: (options.raw ?? draft.notes).slice(0, 500),
      parsed: JSON.parse(JSON.stringify(parsed)),
      status: "CONFIRM",
      expiresAt: new Date(Date.now() + INTAKE_MS),
    },
  });
  await botReply(client, draftText(draft, { preface: options.preface, guessed: options.guessed, typeUnsure: options.typeUnsure }), false);
}

/** A reply while an income / expense entry is waiting: haan saves, cancel drops, anything else edits it. */
export async function handleMoneyIntake(client: Target, intake: { id: string; parsed: unknown }, body: string, now = new Date(), fetchImpl?: FetchLike): Promise<void> {
  const pending = intake.parsed as MoneyIntake;
  if (CANCEL.test(body) || isNegativeCancel(body)) {
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    if (pending.attachmentId) await prisma.moneyAttachment.deleteMany({ where: { id: pending.attachmentId, entry: null } });
    await botReply(client, "Theek hai, entry cancel kar di. Kuch save nahi hua.", false);
    return;
  }
  if (CONFIRM.test(body) || isAffirmativeConfirm(body)) {
    const claimed = await prisma.intake.updateMany({ where: { id: intake.id, status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "POSTED" } });
    if (claimed.count === 0) return;
    const draft = pending.draft;
    await prisma.moneyEntry.create({
      data: {
        workspaceId: client.workspaceId,
        clientId: client.id,
        type: draft.type,
        amount: draft.amount,
        category: draft.category,
        entryDate: draft.date,
        mode: normalizeMode(draft.mode),
        party: draft.party,
        notes: draft.notes,
        ...fitDetails(normalizeMode(draft.mode), draft),
        source: "WHATSAPP",
        attachmentId: pending.attachmentId || null,
      },
    });
    await rememberCategory(client, draft.type, draft.category);
    await recordTrainingExample({
      workspaceId: client.workspaceId,
      clientId: client.id,
      flow: "money",
      intent: draft.type.toLowerCase(),
      userMessage: draft.notes || draft.category,
      verifiedOutput: {
        type: draft.type,
        amount: draft.amount,
        category: draft.category,
        party: draft.party || null,
        date: draft.date,
        mode: normalizeMode(draft.mode),
      },
    });
    const today = indiaDate(now);
    let todayTotal: { type: MoneyType; amount: number } | undefined;
    if (draft.date === today) {
      const sum = await prisma.moneyEntry.aggregate({ where: { clientId: client.id, type: draft.type, entryDate: today }, _sum: { amount: true } });
      todayTotal = { type: draft.type, amount: Number(sum._sum.amount ?? 0) };
    }
    await botReply(client, savedText(draft, todayTotal));
    return;
  }
  const custom = await customCategories(client.id);
  const known = [...allCategories("INCOME", custom), ...allCategories("EXPENSE", custom)];
  const command = readMoneyCommand(body, now, custom);
  if (command?.kind === "entry" && command.draft.amount !== pending.draft.amount && !/^\s*(amount|amt|rs|₹)\b/i.test(body) && /[a-z]{3,}/i.test(body.replace(/\b(rs|amount|upi|cash|bank|card|kal|aaj)\b/gi, ""))) {
    await startMoneyEntry(client, body, command, now, "Pichli entry chhod di, ye nayi entry hai:");
    return;
  }
  const correction = readEdits(body, now, known);
  if (command?.kind === "query" && !(Object.keys(correction).length && /\b(hai|hain|tha|thi)\b/i.test(body) && !/\b(kitna|kitni|kitne|total|report|summary|dikhao|batao|list)\b/i.test(body))) {
    await answerQuery(client, command.view, command.type, command.range);
    await botReply(client, "(Ek entry abhi save hone ka wait kar rahi hai: haan ya cancel likhiye.)", false);
    return;
  }
  const changes = readEdits(body, now, known);
  if (Object.keys(changes).length) {
    const next = applyEdits(pending.draft, changes, custom);
    const updated: MoneyIntake = { ...pending, draft: next, guessed: changes.category ? false : pending.guessed, typeUnsure: changes.type ? false : pending.typeUnsure };
    await prisma.intake.update({ where: { id: intake.id }, data: { parsed: JSON.parse(JSON.stringify(updated)), expiresAt: new Date(Date.now() + INTAKE_MS) } });
    await botReply(client, draftText(next, { preface: "Badal diya.", guessed: updated.guessed, typeUnsure: updated.typeUnsure }), false);
    return;
  }
  const settings = aiSettingsFromEnv();
  if (aiEnabled(settings)) {
    const wsCtx = await buildWorkspaceAiContext(client.id, client.workspaceId, body, { fetchImpl });
    const ai = await readMoneyEditWithAi(body, pending.draft, categoryLists(custom), settings, fetchImpl ?? (globalThis.fetch as unknown as FetchLike), now, wsCtx);
    if (ai?.correction) {
      const next = applyEdits(pending.draft, ai.changes, custom);
      const updated: MoneyIntake = { ...pending, draft: next, guessed: ai.changes.category ? false : pending.guessed, typeUnsure: ai.changes.type ? false : pending.typeUnsure };
      await prisma.intake.update({ where: { id: intake.id }, data: { parsed: JSON.parse(JSON.stringify(updated)), expiresAt: new Date(Date.now() + INTAKE_MS) } });
      await botReply(client, draftText(next, { preface: "Badal diya.", guessed: updated.guessed, typeUnsure: updated.typeUnsure }), false);
      return;
    }
  }
  await botReply(client, "Ye samajh nahi aaya, entry waisi hi rakhi hai.\nBadalne ke liye likhiye, jaise: *nahi 60 tha* · *ye income hai* · *category chai* · *party Suresh* · *kal ka hai*\n\n" + draftText(pending.draft, { guessed: pending.guessed, typeUnsure: pending.typeUnsure }), false);
}

async function startMoneyEntry(
  client: Target,
  body: string,
  command: Extract<NonNullable<ReturnType<typeof readMoneyCommand>>, { kind: "entry" }>,
  now: Date,
  preface = "",
  fetchImpl?: FetchLike,
) {
  let draft = command.draft;
  let guessed = command.categoryGuessed;
  let typeUnsure = !command.typeCertain;
  const settings = aiSettingsFromEnv();
  if ((guessed || typeUnsure || !draft.party) && aiEnabled(settings)) {
    const custom = await customCategories(client.id);
    const wsCtx = await buildWorkspaceAiContext(client.id, client.workspaceId, body, { fetchImpl });
    const refined = await refineMoneyDraft(body, draft, categoryLists(custom), settings, fetchImpl ?? (globalThis.fetch as unknown as FetchLike), now, wsCtx);
    if ("draft" in refined) {
      guessed = guessed && refined.draft.category === draft.category;
      typeUnsure = false;
      draft = refined.draft;
    } else {
      console.warn("[money] AI refine skipped:", refined.error);
    }
  }
  await startMoneyDraft(client, draft, { preface, guessed, typeUnsure, raw: body });
}

/**
 * Income / expense messages: entries, questions, undo, edits of the last entry and categories.
 * Returns false when the message is not about income / expense, so the rest of the bot handles it.
 */
export async function handleMoneyText(client: Target, body: string, options: { now?: Date; fetchImpl?: FetchLike } = {}): Promise<boolean> {
  const now = options.now ?? new Date();
  const custom = await customCategories(client.id);
  const command = readMoneyCommand(body, now, custom);
  if (!command) {
    // AI NLU fallback for typo-heavy / natural Hinglish income or expense messages missed by regex rules.
    const settings = aiSettingsFromEnv();
    if (aiEnabled(settings) && /\d/.test(body)) {
      const wsCtx = await buildWorkspaceAiContext(client.id, client.workspaceId, body, { fetchImpl: options.fetchImpl });
      const fallback = await parseMoneyFallbackWithAi(body, categoryLists(custom), settings, options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike), now, wsCtx);
      if (fallback) {
        await startMoneyDraft(client, fallback.draft, { raw: body });
        return true;
      }
    }
    return false;
  }
  switch (command.kind) {
    case "entry":
      await startMoneyEntry(client, body, command, now, "", options.fetchImpl);
      return true;
    case "query":
      await answerQuery(client, command.view, command.type, command.range);
      return true;
    case "undo": {
      const last = await prisma.moneyEntry.findFirst({ where: { clientId: client.id }, orderBy: { createdAt: "desc" } });
      if (!last) return false;
      await prisma.moneyEntry.delete({ where: { id: last.id } });
      if (last.attachmentId) await prisma.moneyAttachment.deleteMany({ where: { id: last.attachmentId } });
      await botReply(client, "🗑️ Pichli entry hata di: " + rowText(toRow(last)));
      return true;
    }
    case "last": {
      const last = await prisma.moneyEntry.findFirst({ where: { clientId: client.id }, orderBy: { createdAt: "desc" } });
      if (!last) return false;
      await botReply(client, "Pichli entry: " + rowText(toRow(last)) + "\nBadalni ho to: last entry amount 450 / last entry category Travel / undo", false);
      return true;
    }
    case "edit_last": {
      const last = await prisma.moneyEntry.findFirst({ where: { clientId: client.id }, orderBy: { createdAt: "desc" } });
      if (!last) {
        await botReply(client, "Abhi tak koi income/expense entry save nahi hui hai.", false);
        return true;
      }
      const before = toRow(last);
      const next = applyEdits({ type: before.type, amount: before.amount, category: before.category, date: before.date, mode: before.mode as MoneyDraft["mode"], party: before.party, notes: before.notes, reference: last.reference, bankName: last.bankName, bankType: last.bankType }, command.changes, custom);
      await prisma.moneyEntry.update({
        where: { id: last.id },
        data: { type: next.type, amount: next.amount, category: next.category, entryDate: next.date, mode: normalizeMode(next.mode), party: next.party, notes: next.notes, ...fitDetails(normalizeMode(next.mode), next) },
      });
      await rememberCategory(client, next.type, next.category);
      await botReply(client, "✏️ Pichli entry badal di: " + rowText({ ...before, ...next }));
      return true;
    }
    case "categories": {
      const lists = categoryLists(custom);
      await botReply(
        client,
        ["*Kharcha categories:*", lists.EXPENSE.join(", "), "", "*Income categories:*", lists.INCOME.join(", "), "", "Nayi category: category add Gym (income ke liye: income category add Freelance)"].join("\n"),
        false,
      );
      return true;
    }
    case "add_category": {
      const existing = matchCategory(command.name, allCategories(command.type, custom));
      if (existing) {
        await botReply(client, existing + " pehle se " + (command.type === "INCOME" ? "income" : "kharcha") + " categories me hai.", false);
        return true;
      }
      await rememberCategory(client, command.type, command.name);
      await botReply(client, "✅ Nayi " + (command.type === "INCOME" ? "income" : "kharcha") + " category jod di: " + command.name);
      return true;
    }
  }
}

async function answerQuery(client: Target, view: Parameters<typeof reportText>[0], type: MoneyType | null, range: { from: string; to: string; label: string }) {
  const entries = await prisma.moneyEntry.findMany({
    where: { clientId: client.id, entryDate: { gte: range.from, lte: range.to } },
    orderBy: { entryDate: "desc" },
    take: 5000,
  });
  let invoices: { sales: number; purchases: number } | undefined;
  if (view === "summary" || view === "vs") {
    const vouchers = await prisma.voucherDraft.findMany({
      where: { clientId: client.id, kind: { in: ["SALES", "PURCHASE"] }, voucherDate: { gte: range.from, lte: range.to } },
      select: { kind: true, amount: true },
    });
    invoices = {
      sales: vouchers.filter((item) => item.kind === "SALES").reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
      purchases: vouchers.filter((item) => item.kind === "PURCHASE").reduce((sum, item) => sum + (Number(item.amount) || 0), 0),
    };
  }
  await botReply(client, reportText(view, type, range, entries.map(toRow), invoices), false);
}

/** Starts an expense (or income) entry from a bill photo / PDF the model has read. */
export async function startMoneyFromDocument(
  client: Target,
  doc: { party: string; date: string; total: number | null; mode: string; items: { name: string }[]; invoiceNo: string },
  file: { filename: string | null; caption: string; mime: string; bytes: Buffer; source: string },
  type: MoneyType,
  now: Date,
): Promise<boolean> {
  if (!doc.total || doc.total <= 0) return false;
  const custom = await customCategories(client.id);
  const words = [file.caption, doc.party, ...doc.items.map((item) => item.name)].join(" ");
  const suggestion = suggestCategory(words, type, custom.filter((item) => item.type === type).map((item) => item.name));
  const attachment = await prisma.moneyAttachment.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: client.id,
      filename: (file.filename || (file.source === "PDF" ? "bill.pdf" : "bill.jpg")).slice(0, 120),
      mime: file.mime,
      bytes: new Uint8Array(file.bytes),
    },
  });
  const mode = moneyMode(file.caption) || (doc.mode === "bank" ? "Bank" : "Cash");
  const draft: MoneyDraft = {
    type,
    amount: Math.round(doc.total * 100) / 100,
    category: suggestion.name,
    date: (file.caption && entryDate(file.caption, now) !== indiaDate(now) ? entryDate(file.caption, now) : "") || doc.date || indiaDate(now),
    mode,
    party: doc.party.slice(0, 80),
    ...fitDetails(mode, readPaymentDetails(file.caption)),
    notes: [file.source + " se padha", doc.invoiceNo ? "Bill " + doc.invoiceNo : "", doc.items.slice(0, 3).map((item) => item.name).join(", "), file.caption].filter(Boolean).join(" · ").slice(0, 200),
  };
  await startMoneyDraft(client, draft, {
    preface: "📎 " + file.source + " padh liya. Bill save kar liya hai, entry confirm kar dijiye.",
    guessed: suggestion.guessed,
    attachmentId: attachment.id,
    raw: file.filename || file.caption || file.source,
  });
  return true;
}

/** The AI said income or expense for a message the rules did not take. */
export async function startMoneyFromUnderstanding(
  client: Target,
  body: string,
  extraction: { intent: string; amount?: number | null; party?: string | null; date?: string | null; category?: string | null },
  now = new Date(),
): Promise<void> {
  const type: MoneyType = extraction.intent === "income" ? "INCOME" : "EXPENSE";
  const custom = await customCategories(client.id);
  const base = readEntry(body, now, custom, type);
  const amount = base?.kind === "entry" ? base.draft.amount : extraction.amount ?? 0;
  if (!amount) {
    await botReply(client, (type === "INCOME" ? "Income" : "Kharcha") + " kitne ka tha? Amount ke saath dobara likhiye, jaise: " + (type === "INCOME" ? "5000 salary aayi" : "petrol 500"), false);
    return;
  }
  const draft: MoneyDraft = base?.kind === "entry"
    ? base.draft
    : { type, amount, category: OTHER[type], date: entryDate(body, now), mode: moneyMode(body) || "Cash", party: "", notes: body.slice(0, 200), ...fitDetails(moneyMode(body) || "Cash", readPaymentDetails(body)) };
  const lists = categoryLists(custom);
  const category = extraction.category ? matchCategory(extraction.category, lists[type]) || cleanCategoryName(extraction.category) : "";
  const guessed = !category && (base?.kind !== "entry" || base.categoryGuessed);
  await startMoneyDraft(
    client,
    { ...draft, amount, category: category || draft.category, party: draft.party || (extraction.party ?? "").slice(0, 80), date: extraction.date && /^\d{4}-\d{2}-\d{2}$/.test(extraction.date) && !base ? extraction.date : draft.date },
    { guessed, raw: body },
  );
}

// ---------- web app ----------

export type MoneyFilters = { clientId?: string; from?: string; to?: string; type?: string; category?: string; mode?: string; q?: string };

async function scopedClients(workspaceId: string, viewer: Viewer) {
  return prisma.client.findMany({ where: clientScope(workspaceId, viewer), orderBy: { name: "asc" }, select: { id: true, name: true } });
}

async function scopedClient(workspaceId: string, clientId: string, viewer: Viewer) {
  const client = await prisma.client.findFirst({ where: { id: clientId, ...clientScope(workspaceId, viewer) }, select: { id: true, workspaceId: true, name: true } });
  if (!client) throw new ChatError("Client not found.", 404);
  return client;
}

function assertCanWrite(viewer: Viewer) {
  if (viewer.role === "CLIENT") throw new ChatError("Only your accountant can change entries here.", 403);
}

function whereFor(workspaceId: string, viewer: Viewer, filters: MoneyFilters): Prisma.MoneyEntryWhereInput {
  const q = (filters.q ?? "").trim();
  return {
    workspaceId,
    client: clientScope(workspaceId, viewer),
    ...(filters.clientId ? { clientId: filters.clientId } : {}),
    ...(filters.from || filters.to ? { entryDate: { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lte: filters.to } : {}) } } : {}),
    ...(filters.type === "INCOME" || filters.type === "EXPENSE" ? { type: filters.type } : {}),
    ...(filters.category ? { category: filters.category } : {}),
    ...(filters.mode ? { mode: filters.mode } : {}),
    ...(q
      ? { OR: [{ party: { contains: q, mode: "insensitive" as const } }, { notes: { contains: q, mode: "insensitive" as const } }, { category: { contains: q, mode: "insensitive" as const } }, { reference: { contains: q, mode: "insensitive" as const } }, { bankName: { contains: q, mode: "insensitive" as const } }] }
      : {}),
  };
}

export async function listMoney(workspaceId: string, viewer: Viewer, filters: MoneyFilters) {
  const clients = await scopedClients(workspaceId, viewer);
  const clientId = filters.clientId && clients.some((client) => client.id === filters.clientId) ? filters.clientId : clients.length === 1 ? clients[0]!.id : "";
  const today = indiaDate(new Date());
  const from = filters.from || today.slice(0, 8) + "01";
  const to = filters.to || today;
  const where = whereFor(workspaceId, viewer, { ...filters, clientId: clientId || undefined, from, to });
  const [entries, custom] = await Promise.all([
    prisma.moneyEntry.findMany({
      where,
      orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }],
      take: 20000,
      select: { id: true, clientId: true, type: true, amount: true, category: true, entryDate: true, mode: true, reference: true, bankName: true, bankType: true, party: true, notes: true, source: true, attachmentId: true, createdAt: true, client: { select: { name: true } } },
    }),
    prisma.moneyCategory.findMany({
      where: { workspaceId, client: clientScope(workspaceId, viewer), ...(clientId ? { clientId } : {}) },
      orderBy: { name: "asc" },
      select: { id: true, clientId: true, type: true, name: true },
    }),
  ]);
  const rows = entries.map(toRow);
  const customList = custom.map((item) => ({ type: item.type as MoneyType, name: item.name }));
  return {
    clients,
    clientId,
    range: { from, to },
    canEdit: viewer.role !== "CLIENT",
    modes: MONEY_MODES,
    categories: categoryLists(customList),
    custom: custom.map((item) => ({ ...item, type: item.type as MoneyType })),
    summary: summarize(rows),
    series: series(rows, from, to),
    total: entries.length,
    entries: entries.slice(0, 1000).map((entry) => ({
      id: entry.id,
      clientId: entry.clientId,
      clientName: entry.client.name,
      type: entry.type as MoneyType,
      amount: Number(entry.amount),
      category: entry.category,
      date: entry.entryDate,
      mode: entry.mode,
      reference: entry.reference,
      bankName: entry.bankName,
      bankType: entry.bankType,
      party: entry.party,
      notes: entry.notes,
      source: entry.source,
      hasFile: Boolean(entry.attachmentId),
    })),
  };
}

export type MoneyInput = { clientId: string; type: MoneyType; amount: number; category: string; date: string; mode: string; party?: string; notes?: string; reference?: string; bankName?: string; bankType?: string };

function cleanInput(input: MoneyInput) {
  const category = cleanCategoryName(input.category) || OTHER[input.type];
  return {
    type: input.type,
    amount: Math.round(input.amount * 100) / 100,
    category,
    entryDate: input.date,
    mode: normalizeMode(input.mode),
    party: (input.party ?? "").trim().slice(0, 80),
    notes: (input.notes ?? "").trim().slice(0, 300),
    ...fitDetails(normalizeMode(input.mode), {
      reference: (input.reference ?? "").trim().replace(/\s+/g, " ").slice(0, 40),
      bankName: (input.bankName ?? "").trim().slice(0, 60),
      bankType: (BANK_TYPES as string[]).includes(input.bankType ?? "") ? input.bankType : "",
    }),
  };
}

export async function createMoney(workspaceId: string, viewer: Viewer, input: MoneyInput) {
  assertCanWrite(viewer);
  const client = await scopedClient(workspaceId, input.clientId, viewer);
  const data = cleanInput(input);
  const entry = await prisma.moneyEntry.create({ data: { ...data, workspaceId, clientId: client.id, source: "MANUAL", createdById: viewer.userId } });
  await rememberCategory(client, data.type, data.category);
  return { id: entry.id };
}

export async function updateMoney(workspaceId: string, viewer: Viewer, id: string, input: Omit<MoneyInput, "clientId">) {
  assertCanWrite(viewer);
  const entry = await prisma.moneyEntry.findFirst({ where: { id, workspaceId, client: clientScope(workspaceId, viewer) } });
  if (!entry) throw new ChatError("Entry not found.", 404);
  const data = cleanInput({ ...input, clientId: entry.clientId });
  await prisma.moneyEntry.update({ where: { id }, data });
  await rememberCategory({ id: entry.clientId, workspaceId }, data.type, data.category);
  return { id };
}

export async function deleteMoney(workspaceId: string, viewer: Viewer, id: string) {
  assertCanWrite(viewer);
  const entry = await prisma.moneyEntry.findFirst({ where: { id, workspaceId, client: clientScope(workspaceId, viewer) } });
  if (!entry) throw new ChatError("Entry not found.", 404);
  await prisma.moneyEntry.delete({ where: { id } });
  if (entry.attachmentId) await prisma.moneyAttachment.deleteMany({ where: { id: entry.attachmentId } });
  return { ok: true };
}

export async function moneyFile(workspaceId: string, viewer: Viewer, id: string) {
  const entry = await prisma.moneyEntry.findFirst({ where: { id, workspaceId, client: clientScope(workspaceId, viewer) }, select: { attachment: true } });
  if (!entry?.attachment) throw new ChatError("No bill attached to this entry.", 404);
  return entry.attachment;
}

export async function addCategory(workspaceId: string, viewer: Viewer, input: { clientId: string; type: MoneyType; name: string }) {
  assertCanWrite(viewer);
  const client = await scopedClient(workspaceId, input.clientId, viewer);
  const name = cleanCategoryName(input.name);
  if (name.length < 2) throw new ChatError("Category name is too short.", 400);
  const custom = await customCategories(client.id);
  const existing = matchCategory(name, allCategories(input.type, custom));
  if (existing && existing.toLowerCase() === name.toLowerCase()) throw new ChatError(existing + " already exists.", 409);
  return prisma.moneyCategory.create({ data: { workspaceId, clientId: client.id, type: input.type, name } });
}

export async function renameCategory(workspaceId: string, viewer: Viewer, id: string, name: string) {
  assertCanWrite(viewer);
  const category = await prisma.moneyCategory.findFirst({ where: { id, workspaceId, client: clientScope(workspaceId, viewer) } });
  if (!category) throw new ChatError("Category not found.", 404);
  const clean = cleanCategoryName(name);
  if (clean.length < 2) throw new ChatError("Category name is too short.", 400);
  if (DEFAULT_CATEGORIES[category.type as MoneyType].some((item) => item.toLowerCase() === clean.toLowerCase())) throw new ChatError(clean + " is a built-in category.", 409);
  const clash = await prisma.moneyCategory.findFirst({ where: { clientId: category.clientId, type: category.type, name: clean, id: { not: id } } });
  if (clash) throw new ChatError(clean + " already exists.", 409);
  await prisma.$transaction([
    prisma.moneyCategory.update({ where: { id }, data: { name: clean } }),
    prisma.moneyEntry.updateMany({ where: { clientId: category.clientId, type: category.type, category: category.name }, data: { category: clean } }),
  ]);
  return { id, name: clean };
}

/** Removes a custom category; its entries move to Other Income / Other Expense. */
export async function deleteCategory(workspaceId: string, viewer: Viewer, id: string) {
  assertCanWrite(viewer);
  const category = await prisma.moneyCategory.findFirst({ where: { id, workspaceId, client: clientScope(workspaceId, viewer) } });
  if (!category) throw new ChatError("Category not found.", 404);
  const type = category.type as MoneyType;
  const [, moved] = await prisma.$transaction([
    prisma.moneyCategory.delete({ where: { id } }),
    prisma.moneyEntry.updateMany({ where: { clientId: category.clientId, type: category.type, category: category.name }, data: { category: OTHER[type] } }),
  ]);
  return { moved: moved.count };
}

export async function exportMoney(workspaceId: string, viewer: Viewer, format: "csv" | "xlsx", filters: MoneyFilters) {
  const data = await listMoney(workspaceId, viewer, filters);
  const entries = await prisma.moneyEntry.findMany({
    where: whereFor(workspaceId, viewer, { ...filters, clientId: data.clientId || undefined, from: data.range.from, to: data.range.to }),
    orderBy: [{ entryDate: "asc" }, { createdAt: "asc" }],
    include: { client: { select: { name: true } } },
    take: 50000,
  });
  const header = ["Date", "Type", "Category", "Amount", "Mode", "Ref / UTR / Cheque no.", "Bank type", "Bank name", "Party", "Notes", "Source", "Client"];
  const rows = entries.map((entry) => [entry.entryDate, entry.type === "INCOME" ? "Income" : "Expense", entry.category, Number(entry.amount), entry.mode, entry.reference, entry.bankType, entry.bankName, entry.party, entry.notes, entry.source, entry.client.name]);
  const s = data.summary;
  const name = "income-expense-" + data.range.from + "-to-" + data.range.to;
  if (format === "csv") {
    const lines = [header, ...rows, [], ["Total income", "", "", s.income], ["Total expense", "", "", s.expense], ["Net", "", "", s.net]];
    return { mime: "text/csv", filename: name + ".csv", body: lines.map((row) => row.map((cell) => '"' + String(cell).replaceAll('"', '""') + '"').join(",")).join("\n") };
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header, ...rows]), "Entries");
  const summaryRows = [
    ["Period", dmy(data.range.from) + " to " + dmy(data.range.to)],
    ["Total income", s.income],
    ["Total expense", s.expense],
    ["Net", s.net],
    [],
    ["Category", "Type", "Amount", "Entries"],
    ...s.byCategory.INCOME.map((item) => [item.name, "Income", item.amount, item.count]),
    ...s.byCategory.EXPENSE.map((item) => [item.name, "Expense", item.amount, item.count]),
  ];
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(summaryRows), "Summary");
  const body = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename: name + ".xlsx", body };
}


/** Starts an income / expense draft the AI read from a casual message the rules did not understand. */
export async function startMoneyFromCasual(
  client: Target,
  body: string,
  read: { intent: string; amount: number | null; category: string | null; party: string | null; date: string | null; mode: string | null; reference?: string | null; bankName?: string | null; bankType?: string | null },
  now = new Date(),
): Promise<boolean> {
  if (!read.amount) return false;
  const type: MoneyType = read.intent === "income" ? "INCOME" : "EXPENSE";
  const custom = await customCategories(client.id);
  const lists = categoryLists(custom);
  const aiCategory = read.category ? matchCategory(read.category, lists[type]) || cleanCategoryName(read.category) : "";
  const suggestion = suggestCategory(body, type, custom.filter((item) => item.type === type).map((item) => item.name));
  const draft: MoneyDraft = {
    type,
    amount: Math.round(read.amount * 100) / 100,
    category: suggestion.guessed ? aiCategory || suggestion.name : suggestion.name,
    date: read.date ?? entryDate(body, now),
    mode: moneyMode(body) || (read.mode ? normalizeMode(read.mode) : "Cash"),
    party: (read.party ?? "").slice(0, 80),
    notes: body.slice(0, 200),
  };
  const ruled = readPaymentDetails(body);
  Object.assign(draft, fitDetails(draft.mode, { reference: ruled.reference || read.reference || "", bankName: ruled.bankName || read.bankName || "", bankType: ruled.bankType || read.bankType || "" }));
  await startMoneyDraft(client, draft, { guessed: suggestion.guessed && !aiCategory, raw: body });
  return true;
}
