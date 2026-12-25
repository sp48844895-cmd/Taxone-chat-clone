import { buildWorkspaceAiContext } from "@/server/ai-context";
import { recordTrainingExample } from "@/server/ai-training";
import "server-only";

import { aiUsageContext, withAiUsageContext } from "@/lib/ai-usage/record";
import "@/server/ai-usage-store";

import * as XLSX from "xlsx";

import type { Prisma, StockMoveType, VoucherSource } from "@prisma/client";

import { prisma } from "@/lib/db";
import type { DocItem } from "@/lib/desk/doc-extract";
import { indiaDate } from "@/lib/desk/nlu";
import { aiEnabled, aiSettingsFromEnv, type FetchLike } from "@/lib/desk/nlu-ai";
import { dmy, readMoneyCommand } from "@/lib/money/parse";
import { rupees } from "@/lib/money/report";
import { specFromAi } from "@/lib/stock/pack";
import { hasPack, rateToItem, ratePerBase, toItemQty, type PackInfo } from "@/lib/stock/units";
import { matchLinesWithAi, readStockDraftReplyWithAi, readStockEditWithAi, readStockMessageWithAi } from "@/lib/stock/ai";
import { isNaturalItemSentence, readAwaitedItemName, readNaturalItem } from "@/lib/stock/natural";
import { extractStockFollowUpWithAI } from "@/lib/ai/followup-nlu";
import { matchExactControlCommand } from "@/lib/ai/router";
import { isAffirmativeConfirm, isNegativeCancel } from "@/lib/desk/confirm";
import { cleanItemName, itemsInText, matchItem, nameScore, normalizeName, unitOf, UNIT_LIST, type StockItemLite } from "@/lib/stock/match";
import { applySpecEdit, cleanNameWords, readAddIntent, readFreeItem, readSpecEdit, readStockCommand, type ItemField, type ItemSpec, type SpecEdit } from "@/lib/stock/parse";
import { isFillerItemName } from "@/lib/stock/parse";
import {
  isLow,
  itemCard,
  listText,
  lowAlert,
  lowText,
  movementSummary,
  movers,
  qtyText,
  reportText,
  round2,
  round3,
  specText,
  stockValue,
  valueText,
  type MovementRow,
  type StockRow,
} from "@/lib/stock/report";
import { clientScope, type Viewer } from "@/server/access";
import { applySpecHsnReply, HSN_BUTTONS, hsnAskText, nextHsnQuestion, specHsnFields } from "@/lib/accounting/hsn-flow";
import { stockDraftStep } from "@/lib/stock/intake-step";
import {
  batchAllDone,
  canSaveBatchItem,
  newBatchItem,
  parseStockBatchButton,
  batchHsnChoiceButtons,
  batchSavedWithoutHsnMessage,
  refreshBatchItem,
  stockBatchButtons,
  stockBatchCardText,
  type StockBatchItem,
  type StockMultiBatchAction,
} from "@/lib/stock/stock-batch";
import { BOT_SAVE_PROMPT } from "@/lib/whatsapp/bot-messages";
import { botReply, botReplyWithButtons } from "@/server/bot-reply";
import { ChatError } from "@/server/errors";

type Target = { id: string; workspaceId: string; phone: string; name: string };

type NewLine = { name: string; qty: number; unit: string; rate: number | null; gstRate: number | null; unitGiven?: string };

async function askBatchHsn(client: Target, name: string) {
  await botReplyWithButtons(
    client,
    "*" +
      name +
      "* — save karne ke liye HSN/SAC chahiye.\n\nNeeche se option choose karein, ya seedha HSN code likh kar bhejiye.\n_GST aur invoice tab tak final nahi jab tak HSN confirm na ho — skip par bhi item save ho sakta hai._",
    batchHsnChoiceButtons(),
    { important: false, footer: "HSN likhein · Category · Skip HSN & Save" },
  );
}

export type StockAction =
  | { op: "add_item"; spec: ItemSpec }
  | { op: "add_item_batch"; category: string; specs: ItemSpec[] }
  | StockMultiBatchAction
  | { op: "move"; itemId: string; name: string; dir: "IN" | "OUT"; qty: number; rate: number | null; reason: string; date: string }
  | { op: "adjust"; itemId: string; name: string; target: number; reason: string; date: string }
  | { op: "set"; itemId: string; name: string; field: ItemField; value: string | number | string[]; per?: string }
  | { op: "delete_item"; itemId: string; name: string }
  | { op: "create_items"; voucherId: string; kind: "SALES" | "PURCHASE"; date: string; lines: NewLine[] };

export type StockIntake = { v: "stock"; stock: true; action: StockAction };

const INTAKE_MS = 2 * 60 * 60 * 1000;
const ASK_SAVE = "\n\n" + BOT_SAVE_PROMPT;

export function isStockIntake(parsed: unknown): parsed is StockIntake {
  return Boolean(parsed && typeof parsed === "object" && (parsed as { stock?: unknown }).stock === true && (parsed as { action?: unknown }).action);
}

export function isStockMultiBatchIntake(parsed: unknown): boolean {
  return isStockIntake(parsed) && isMultiBatchAction(parsed.action);
}

type ItemRecord = Prisma.StockItemGetPayload<object>;

/** What an item's unit, pack and rate basis are, as the unit helpers want them. */
function packOf(item: { unit: string; packUnit: string; packSize: Prisma.Decimal | number; ratePer: string }): PackInfo {
  return { unit: item.unit, packUnit: item.packUnit, packSize: Number(item.packSize), ratePer: item.ratePer };
}

function toRow(item: ItemRecord, moved: number): StockRow {
  const current = round3(Number(item.openingStock) + moved);
  const purchasePrice = Number(item.purchasePrice);
  return {
    id: item.id,
    name: item.name,
    modelName: item.modelName || "",
    unit: item.unit,
    packUnit: item.packUnit,
    packSize: Number(item.packSize),
    ratePer: item.ratePer,
    hsn: item.hsn,
    gstRate: Number(item.gstRate),
    sku: item.sku,
    category: item.category,
    aliases: item.aliases,
    purchasePrice,
    salePrice: Number(item.salePrice),
    openingStock: Number(item.openingStock),
    lowStock: Number(item.lowStock),
    current,
    value: round2(Math.max(current, 0) * ratePerBase(purchasePrice, packOf(item))),
    low: isLow(current, Number(item.lowStock)),
  };
}

async function loadRows(where: Prisma.StockItemWhereInput): Promise<(StockRow & { clientId: string })[]> {
  const items = await prisma.stockItem.findMany({ where, orderBy: { name: "asc" }, take: 5000 });
  if (!items.length) return [];
  const sums = await prisma.stockMovement.groupBy({ by: ["itemId"], where: { itemId: { in: items.map((item) => item.id) } }, _sum: { qty: true } });
  const moved = new Map(sums.map((row) => [row.itemId, Number(row._sum.qty ?? 0)]));
  return items.map((item) => ({ ...toRow(item, moved.get(item.id) ?? 0), clientId: item.clientId }));
}

async function currentOf(itemId: string): Promise<number> {
  const [item, sum] = await Promise.all([
    prisma.stockItem.findUnique({ where: { id: itemId }, select: { openingStock: true } }),
    prisma.stockMovement.aggregate({ where: { itemId }, _sum: { qty: true } }),
  ]);
  return round3(Number(item?.openingStock ?? 0) + Number(sum._sum.qty ?? 0));
}

const lite = (rows: StockRow[]): StockItemLite[] => rows.map((row) => ({ id: row.id, name: row.name, aliases: row.aliases, unit: row.unit }));

// ---------- invoices ----------

/** Invoice lines for the voucher: the bill's items when it had them, else one line for the whole amount. */
export function voucherLines(items: DocItem[] | undefined, fallback: { description: string; amount: string; gstRate: string }) {
  const usable = (items ?? []).filter((item) => item.name && (item.amount || (item.qty && item.rate)));
  if (!usable.length) return [fallback];
  return usable.slice(0, 200).map((item) => ({
    description: item.name.slice(0, 120),
    modelName: (item.modelName || "").slice(0, 120),
    hsn: (item.hsn || "").slice(0, 16),
    quantity: item.qty ? String(item.qty) : "",
    rate: item.rate ? String(item.rate) : "",
    amount: String(round2(item.amount ?? (item.qty ?? 0) * (item.rate ?? 0))),
    gstRate: item.gstRate !== null && item.gstRate !== undefined ? String(item.gstRate) : fallback.gstRate,
  }));
}

export type VoucherStock = { note: string; unmatched: NewLine[] };

/**
 * Moves stock for a new sale (out) or purchase (in) invoice. Bill items are matched to the
 * customer's items by name (AI when the name is not close enough); a typed message only moves
 * items it names with a quantity. Lines that match nothing come back so the customer can be
 * asked whether to add them. Never throws: stock must not stop an invoice from saving.
 */
export async function applyVoucherStock(
  client: { id: string; workspaceId: string },
  voucher: { id: string; kind: string; voucherDate: string },
  input: { items?: DocItem[]; raw?: string; source?: VoucherSource },
  fetchImpl?: FetchLike,
): Promise<VoucherStock> {
  if (!aiUsageContext()) return withAiUsageContext({ workspaceId: client.workspaceId, clientId: client.id }, () => applyVoucherStock(client, voucher, input, fetchImpl));
  const empty = { note: "", unmatched: [] };
  if (voucher.kind !== "SALES" && voucher.kind !== "PURCHASE") return empty;
  try {
    if (await prisma.stockMovement.count({ where: { voucherId: voucher.id } })) return empty;
    const rows = await loadRows({ clientId: client.id });
    const items = lite(rows);
    const matched: { row: StockRow; qty: number; rate: number | null; unit?: string }[] = [];
    const unmatched: NewLine[] = [];
    const lines: NewLine[] = (input.items ?? [])
      .map((item) => ({
        name: cleanItemName(item.name ?? ""),
        qty: item.qty && item.qty > 0 ? item.qty : item.rate && item.amount ? round3(item.amount / item.rate) : 0,
        unit: unitOf(item.unit ?? "") || "pcs",
        unitGiven: unitOf(item.unit ?? ""),
        rate: item.rate ?? (item.qty && item.amount ? round2(item.amount / item.qty) : null),
        gstRate: item.gstRate ?? null,
      }))
      .filter((line) => line.name.length >= 2 && line.qty > 0);
    if (lines.length) {
      const unsure: number[] = [];
      lines.forEach((line, index) => {
        const found = matchItem(line.name, items, 0.86);
        if (found.kind === "match") matched.push({ row: rows.find((row) => row.id === found.item.id)!, qty: line.qty, rate: line.rate, unit: line.unitGiven });
        else unsure.push(index);
      });
      const settings = aiSettingsFromEnv();
      const byAi = unsure.length && items.length && aiEnabled(settings)
        ? await matchLinesWithAi(unsure.map((index) => lines[index]!.name), rows.map((row) => row.name), settings, fetchImpl ?? (globalThis.fetch as unknown as FetchLike))
        : new Map<number, string>();
      unsure.forEach((index, position) => {
        const name = byAi.get(position);
        const row = name ? rows.find((item) => item.name === name) : undefined;
        // Only the same name counts; a different spelling is left for the customer to decide.
        if (row && normalizeName(row.name) === normalizeName(lines[index]!.name)) matched.push({ row, qty: lines[index]!.qty, rate: lines[index]!.rate, unit: lines[index]!.unitGiven });
        else unmatched.push(lines[index]!);
      });
    } else if (input.raw && items.length) {
      for (const found of itemsInText(input.raw, items)) matched.push({ row: rows.find((row) => row.id === found.item.id)!, qty: found.qty, rate: found.rate, unit: found.unit });
    }
    // "10 bag cement" for an item kept in kg: the quantity and the rate in the item's own unit and rate basis.
    for (const line of matched) {
      if (!line.unit) continue;
      const info = packOf(line.row);
      const converted = toItemQty(line.qty, line.unit, info);
      if (converted === null) continue;
      if (line.rate !== null) line.rate = rateToItem(line.rate, line.unit, info);
      line.qty = converted;
    }
    // The same item twice on one bill is one movement.
    const merged = new Map<string, { row: StockRow; qty: number; rate: number | null; unit?: string }>();
    for (const line of matched) {
      const seen = merged.get(line.row.id);
      if (seen) seen.qty += line.qty;
      else merged.set(line.row.id, { ...line });
    }
    if (!merged.size) return { note: "", unmatched };
    const sale = voucher.kind === "SALES";
    const parts: string[] = [];
    const low: Parameters<typeof lowAlert>[0] = [];
    for (const { row, qty, rate } of merged.values()) {
      const price = rate ?? (sale ? row.salePrice : row.purchasePrice);
      await prisma.stockMovement.create({
        data: {
          workspaceId: client.workspaceId,
          clientId: client.id,
          itemId: row.id,
          type: sale ? "SALE" : "PURCHASE",
          qty: sale ? -qty : qty,
          rate: price || 0,
          moveDate: voucher.voucherDate,
          voucherId: voucher.id,
          source: input.source ?? "WHATSAPP",
        },
      });
      if (!sale && rate && !row.purchasePrice) await prisma.stockItem.update({ where: { id: row.id }, data: { purchasePrice: rate } });
      if (sale && rate && !row.salePrice) await prisma.stockItem.update({ where: { id: row.id }, data: { salePrice: rate } });
      const after = round3(row.current + (sale ? -qty : qty));
      parts.push(row.name + " " + (sale ? "−" : "+") + qtyText(qty, row) + " → " + qtyText(after, row));
      if (sale && (isLow(after, row.lowStock) || after <= 0)) low.push({ name: row.name, current: after, lowStock: row.lowStock, ...packOf(row) });
    }
    return { note: "\n📦 Stock: " + parts.join(", ") + lowAlert(low), unmatched };
  } catch (error) {
    console.warn("[stock] invoice stock skipped:", error instanceof Error ? error.message : String(error));
    return empty;
  }
}

/** Saves a question to add the bill's unknown items to stock and returns its text. */
export async function offerNewItems(client: Target, voucher: { id: string; kind: string; voucherDate: string }, lines: NewLine[]): Promise<string> {
  if (!lines.length || (voucher.kind !== "SALES" && voucher.kind !== "PURCHASE")) return "";
  const shown = lines.slice(0, 15);
  const action: StockAction = { op: "create_items", voucherId: voucher.id, kind: voucher.kind, date: voucher.voucherDate, lines: shown };
  await startStockIntake(client, action, "bill items");
  return [
    "",
    "",
    "🆕 Ye items stock me nahi hain:",
    ...shown.map((line) => "• " + line.name + " (" + qtyText(line.qty, line.unit) + (line.rate ? " @ " + rupees(line.rate) : "") + ")"),
    "Inko stock items bana kar stock " + (voucher.kind === "SALES" ? "ghata" : "badha") + " dun? *haan* / *nahi*",
  ].join("\n");
}

// ---------- WhatsApp ----------

function isMultiBatchAction(action: StockAction): action is StockMultiBatchAction {
  return action.op === "add_item_multi";
}

async function startStockIntake(client: Target, action: StockAction, raw: string): Promise<string> {
  await prisma.intake.updateMany({ where: { clientId: client.id, status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "CANCELLED" } });
  const parsed: StockIntake = { v: "stock", stock: true, action };
  const created = await prisma.intake.create({
    data: {
      workspaceId: client.workspaceId,
      clientId: client.id,
      raw: raw.slice(0, 2000),
      parsed: JSON.parse(JSON.stringify(parsed)),
      status: isMultiBatchAction(action) ? "ASKING" : "CONFIRM",
      expiresAt: new Date(Date.now() + INTAKE_MS),
    },
  });
  return created.id;
}

async function ask(client: Target, action: StockAction, text: string, raw: string) {
  await startStockIntake(client, action, raw);
  if (action.op === "add_item") {
    await showPending(client, action, text);
    return;
  }
  await botReply(client, text + ASK_SAVE, false);
}

/** Finds the item a message names, or replies why not and returns null. */
async function pick(client: Target, name: string, rows: StockRow[]): Promise<StockRow | null> {
  const found = matchItem(name, lite(rows));
  if (found.kind === "match") return rows.find((row) => row.id === found.item.id)!;
  if (found.kind === "ambiguous") {
    await botReply(client, "Kaunsa item? " + found.items.map((item) => "*" + item.name + "*").join(" / ") + "\nPoora naam likh kar dobara bhejiye.", false);
    return null;
  }
  await botReply(client, "\"" + name + "\" naam ka item stock me nahi mila." + (rows.length ? "" : " Abhi koi item nahi hai.") + "\nNaya item: *item add " + cleanItemName(name) + " 12 rs 100 pcs*", false);
  return null;
}

/** The newest manual stock change the customer made on WhatsApp: a movement or a new item. */
async function lastStockChange(clientId: string) {
  const [move, item] = await Promise.all([
    prisma.stockMovement.findFirst({ where: { clientId, voucherId: null, source: "WHATSAPP" }, orderBy: { createdAt: "desc" }, include: { item: true } }),
    prisma.stockItem.findFirst({ where: { clientId, createdById: null }, orderBy: { createdAt: "desc" } }),
  ]);
  if (move && (!item || move.createdAt >= item.createdAt)) return { kind: "move" as const, at: move.createdAt, move };
  if (item) return { kind: "item" as const, at: item.createdAt, item };
  return null;
}

async function undoStock(client: Target, explicit: boolean): Promise<boolean> {
  const last = await lastStockChange(client.id);
  if (!last) {
    if (!explicit) return false;
    await botReply(client, "Hatane ke liye koi stock entry nahi mili.", false);
    return true;
  }
  if (!explicit) {
    const money = await prisma.moneyEntry.findFirst({ where: { clientId: client.id }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
    if (money && money.createdAt > last.at) return false;
  }
  if (last.kind === "move") {
    await prisma.stockMovement.delete({ where: { id: last.move.id } });
    const now = await currentOf(last.move.itemId);
    await botReply(client, "🗑️ Pichli stock entry hata di: " + last.move.item.name + " " + (Number(last.move.qty) > 0 ? "+" : "") + qtyText(Number(last.move.qty), packOf(last.move.item)) + ". Ab stock: " + qtyText(now, packOf(last.move.item)));
    return true;
  }
  const invoiceMoves = await prisma.stockMovement.count({ where: { itemId: last.item.id, voucherId: { not: null } } });
  if (invoiceMoves) {
    await botReply(client, last.item.name + " ke bills me entries hain, isliye undo se nahi hataya. Web par Stock page se hata sakte hain.", false);
    return true;
  }
  await prisma.stockItem.delete({ where: { id: last.item.id } });
  await botReply(client, "🗑️ Naya item hata diya: " + last.item.name);
  return true;
}

/**
 * Stock and item messages: item add, stock checks, lists, reports and manual in / out / adjust.
 * Returns false when the message is not about stock, so the rest of the bot handles it.
 */
/** Starts a new-item draft that the AI read from a message the rules did not understand. Returns false when the name is already an item. */
export async function startItemFromAi(client: Target, read: { name: string; unit: string | null; salePrice: number | null; opening: number | null; packUnit?: string | null; packSize?: number | null; ratePer?: string | null; openUnit?: string | null }, raw: string): Promise<void> {
  const rows = await loadRows({ clientId: client.id });
  await offerItem(client, specFromAi({ ...read, name: cleanItemName(cleanNameWords(read.name)) }), rows, raw);
}

/** Messages that may be about stock even when the rules did not read them. */
export function maybeStockMessage(text: string): boolean {
  return /\b(items?|stock|inventory|products?)\b/i.test(text) && text.trim().length <= 200;
}

/**
 * Stock and item messages: item add, stock checks, lists, reports and manual in / out / adjust.
 * Returns false when the message is not about stock, so the rest of the bot handles it.
 */
export async function handleStockText(client: Target, body: string, options: { now?: Date; fetchImpl?: FetchLike } = {}): Promise<boolean> {
  const now = options.now ?? new Date();
  const rows = await loadRows({ clientId: client.id });
  let command = readStockCommand(body, lite(rows), now);
  if (!command || (command.kind === "show" && maybeStockMessage(command.name))) {
    // The rules did not read it as stock, or read "stock ..." as a lookup of a command phrase: ask the model.
    const settings = maybeStockMessage(body) ? aiReady() : null;
    const wsCtx = settings ? await buildWorkspaceAiContext(client.id, client.workspaceId, body, { fetchImpl: options.fetchImpl }) : undefined;
    const ai = settings ? await readStockMessageWithAi(body, settings, aiFetch(options.fetchImpl), wsCtx) : null;
    if (ai?.intent === "add_item") {
      const name = ai.name ? cleanItemName(cleanNameWords(ai.name)) : "";
      command = { kind: "add_item", spec: specFromAi({ ...ai, name }) };
    } else if (command?.kind === "show" && readAddIntent(body).add) {
      return false;
    }
  }
  if (command?.kind === "undo") return undoStock(client, true);
  if (!command) {
    if (readMoneyCommand(body, now)?.kind === "undo") return undoStock(client, false);
    return false;
  }
  return runStockCommand(client, command, rows, body, now);
}

async function runStockCommand(client: Target, command: NonNullable<ReturnType<typeof readStockCommand>>, rows: (StockRow & { clientId: string })[], body: string, now: Date): Promise<boolean> {
  const today = indiaDate(now);
  switch (command.kind) {
    case "list":
      await botReply(client, listText(rows), false);
      return true;
    case "low":
      await botReply(client, lowText(rows), false);
      return true;
    case "value":
      await botReply(client, valueText(rows), false);
      return true;
    case "report": {
      const moves = await prisma.stockMovement.findMany({ where: { clientId: client.id, moveDate: { lte: command.range.to } }, select: { itemId: true, type: true, qty: true, rate: true, moveDate: true } });
      const summary = movementSummary(rows, moves.map(toMoveRow), command.range.from, command.range.to);
      await botReply(client, rows.length ? reportText(command.range, summary) : listText(rows), false);
      return true;
    }
    case "show": {
      const row = await pick(client, command.name, rows);
      if (!row) return true;
      const recent = await prisma.stockMovement.findMany({ where: { itemId: row.id }, orderBy: [{ moveDate: "desc" }, { createdAt: "desc" }], take: 5, include: { voucher: { select: { voucherNumber: true, partyLedger: true } } } });
      await botReply(client, itemCard(row, recent.map((move) => ({ date: move.moveDate, type: moveLabel(move.type), qty: Number(move.qty), note: move.voucher ? move.voucher.voucherNumber + " " + move.voucher.partyLedger : move.reason }))), false);
      return true;
    }
    case "add_item": {
      await offerItem(client, command.spec, rows, body);
      return true;
    }
    case "add_item_batch": {
      await offerItemBatch(client, command.category, command.specs, rows, body);
      return true;
    }
    case "move": {
      const row = await pick(client, command.name, rows);
      if (!row) return true;
      const qty = toItemQty(command.qty, command.unit, row);
      if (qty === null) {
        await botReply(client, row.name + " ki unit " + row.unit + " hai, " + command.unit + " ka size pata nahi.\n1 " + command.unit + " me kitna " + row.unit + "? Likhiye: *" + row.name + " 30 " + row.unit + " ka " + command.unit + "*", false);
        return true;
      }
      const unitNote = command.unit && command.unit !== row.unit && command.unit !== row.packUnit && qty !== command.qty ? "\n(" + qtyText(command.qty, command.unit) + " = " + qtyText(qty, row.unit) + ")" : "";
      const after = round3(row.current + (command.dir === "IN" ? qty : -qty));
      const text = [
        "📦 *" + row.name + "*: " + (command.dir === "IN" ? "+" : "−") + qtyText(qty, row) + (command.dir === "IN" ? " aaya" : " gaya") + (command.reason ? " (" + command.reason + ")" : ""),
        command.rate ? "Rate: " + rupees(command.rate) + (command.unit ? "/" + command.unit : "") : "",
        "Stock: " + qtyText(row.current, row) + " → *" + qtyText(after, row) + "*",
      ].filter(Boolean).join("\n") + unitNote;
      await ask(client, { op: "move", itemId: row.id, name: row.name, dir: command.dir, qty, rate: command.rate === null ? null : rateToItem(command.rate, command.unit, row), reason: command.reason, date: today }, text, body);
      return true;
    }
    case "adjust": {
      const row = await pick(client, command.name, rows);
      if (!row) return true;
      const target = toItemQty(command.qty, command.unit ?? "", row) ?? command.qty;
      if (round3(target) === row.current) {
        await botReply(client, row.name + " ka stock pehle se " + qtyText(row.current, row) + " hai.", false);
        return true;
      }
      const diff = round3(target - row.current);
      await ask(
        client,
        { op: "adjust", itemId: row.id, name: row.name, target, reason: command.reason, date: today },
        "🔧 *" + row.name + "* stock sahi karna: " + qtyText(row.current, row) + " → *" + qtyText(target, row) + "* (" + (diff > 0 ? "+" : "") + qtyText(diff, row.unit) + ")\nReason: " + command.reason,
        body,
      );
      return true;
    }
    case "set": {
      const row = await pick(client, command.name, rows);
      if (!row) return true;
      if (command.field === "pack") {
        const [packUnit, size, unit] = String(command.value).split("|");
        if (unit && unit !== row.unit && row.current !== 0) {
          await botReply(client, row.name + " ka stock " + row.unit + " me hai, pack ko " + unit + " me nahi badal sakte. Pehle " + row.unit + " me size likhiye: *" + row.name + " 30 " + row.unit + " ka " + packUnit + "*", false);
          return true;
        }
        await ask(client, { op: "set", itemId: row.id, name: row.name, field: "pack", value: command.value }, "✏️ *" + row.name + "*: 1 " + packUnit + " = " + size + " " + (unit || row.unit) + "\nStock: *" + qtyText(row.current, { unit: unit || row.unit, packUnit, packSize: Number(size), ratePer: row.ratePer === "pack" || !row.packUnit ? "pack" : row.ratePer }) + "*", body);
        return true;
      }
      const perNote = command.per ? "/" + command.per : "";
      await ask(client, { op: "set", itemId: row.id, name: row.name, field: command.field, value: command.value, per: command.per }, "✏️ *" + row.name + "*: " + fieldLabel(command.field) + " " + fieldValue(row, command.field) + " → *" + (Array.isArray(command.value) ? command.value.join(", ") : fieldText(command.field, command.value)) + perNote + "*", body);
      return true;
    }
    case "delete_item": {
      const row = await pick(client, command.name, rows);
      if (!row) return true;
      await ask(client, { op: "delete_item", itemId: row.id, name: row.name }, "🗑️ *" + row.name + "* item hatana hai? Iski stock history bhi hat jayegi (bills nahi hatenge).", body);
      return true;
    }
  }
  return true;
}

function toMoveRow(move: { itemId: string; type: StockMoveType; qty: Prisma.Decimal | number; rate: Prisma.Decimal | number; moveDate: string }): MovementRow {
  return { itemId: move.itemId, type: move.type, qty: Number(move.qty), rate: Number(move.rate), date: move.moveDate };
}

export function moveLabel(type: StockMoveType | string): string {
  return { PURCHASE: "Purchase", SALE: "Sale", IN: "Stock in", OUT: "Stock out", ADJUST: "Adjust" }[type as StockMoveType] ?? type;
}

const FIELD_LABEL: Record<ItemField, string> = {
  pack: "Pack", salePrice: "Sale rate", purchasePrice: "Purchase rate", lowStock: "Low stock level", hsn: "HSN", gstRate: "GST", unit: "Unit", aliases: "Aliases", sku: "SKU", category: "Category", name: "Naam", modelName: "Model" };
const fieldLabel = (field: ItemField) => FIELD_LABEL[field];

function fieldText(field: ItemField, value: string | number | string[]): string {
  if (Array.isArray(value)) return value.join(", ");
  if (field === "salePrice" || field === "purchasePrice") return rupees(Number(value));
  if (field === "gstRate") return value + "%";
  return String(value || "-");
}

function fieldValue(row: StockRow, field: ItemField): string {
  if (field === "pack") return row.packUnit && row.packSize ? "1 " + row.packUnit + " = " + row.packSize + " " + row.unit : "-";
  return fieldText(field, row[field] as string | number | string[]);
}

function batchSummaryText(category: string, specs: ItemSpec[]): string {
  const title = specs.length === 1 ? "📦 *Naya item*" : `📦 *${specs.length} naye items*`;
  const cat = category ? ` (${category})` : "";
  const lines = specs.map((spec, index) => {
    const qty = spec.opening != null ? qtyText(spec.opening, spec.unit || "pcs") : "?";
    const rate = spec.salePrice != null ? " @ " + rupees(spec.salePrice) : "";
    return `${index + 1}. *${spec.name}* — ${qty}${rate}`;
  });
  return title + cat + "\n\n" + lines.join("\n");
}

async function offerItemBatch(client: Target, category: string, specs: ItemSpec[], rows: StockRow[], raw: string) {
  const fresh = specs.filter((spec) => !rows.some((row) => normalizeName(row.name) === normalizeName(spec.name)));
  const skipped = specs.length - fresh.length;
  if (!fresh.length) {
    await botReply(client, "Ye items pehle se stock me hain.", false);
    return;
  }
  const cat = category && fresh.every((spec) => !spec.category) ? category : category;
  const withCat = fresh.map((spec) => (cat && !spec.category ? { ...spec, category: cat } : spec));
  if (withCat.length >= 2) {
    const note = skipped ? `\n_(${skipped} pehle se list me — chhod diye.)_` : "";
    await offerItemMultiBatch(client, cat, withCat, raw, note);
    return;
  }
  if (skipped) await botReply(client, "(" + skipped + " naam pehle se list me.)", false);
  await offerItem(client, withCat[0]!, rows, raw);
}

async function persistMultiBatch(intakeId: string, action: StockMultiBatchAction) {
  const done = batchAllDone(action.items);
  await prisma.intake.update({
    where: { id: intakeId },
    data: {
      parsed: JSON.parse(JSON.stringify({ v: "stock", stock: true, action })),
      status: done ? "POSTED" : "ASKING",
      expiresAt: new Date(Date.now() + INTAKE_MS),
    },
  });
}

async function sendStockBatchCard(client: Target, intakeId: string, action: StockMultiBatchAction, item: StockBatchItem, index: number) {
  const refreshed = refreshBatchItem(item);
  const total = action.items.length;
  const canSave = refreshed.status === "ready" && canSaveBatchItem(refreshed.spec);
  const text = stockBatchCardText(refreshed.spec, { index: index + 1, total, canSave });
  await botReplyWithButtons(client, text, stockBatchButtons(intakeId, refreshed.id, canSave), {
    important: false,
    footer: "Save Stock · Edit · Cancel",
  });
}

async function offerItemMultiBatch(client: Target, category: string, specs: ItemSpec[], raw: string, note = "") {
  const items = specs.map((spec) => newBatchItem(spec));
  const action: StockMultiBatchAction = { op: "add_item_multi", category, items };
  const intakeId = await startStockIntake(client, action, raw);
  await botReply(
    client,
    "📦 *" +
      items.length +
      " products* — har ek ka alag card neeche hai." +
      note +
      "\n\nHar card par *Save Stock*, *Edit*, *Cancel* hain. HSN missing ho to Save par options milenge (HSN / Category / Skip HSN & Save). Ek item ka kaam doosre ko affect nahi karta.",
    false,
  );
  for (let i = 0; i < action.items.length; i += 1) {
    const row = action.items[i]!;
    if (row.status === "saved" || row.status === "cancelled") continue;
    await sendStockBatchCard(client, intakeId, action, row, i);
  }
  const firstHsn = action.items.find((item) => item.status === "needs_hsn" && !canSaveBatchItem(item.spec));
  if (firstHsn) {
    action.focusId = firstHsn.id;
    await persistMultiBatch(intakeId, action);
    await askBatchHsn(client, firstHsn.spec.name);
  }
}

function applyBatchItemEdit(spec: ItemSpec, body: string): ItemSpec | null {
  const edit = readSpecEdit(body);
  if (edit) return applySpecEdit(spec, edit);
  const hsnTurn = applySpecHsnReply(spec, body);
  if (hsnTurn) return hsnTurn.spec;
  if (/^\d{4,8}$/.test(body.trim())) {
    return { ...spec, hsn: body.trim(), hsnConfirmed: true };
  }
  const again = readFreeItem(body);
  if (again && again.name && nameScore(again.name, spec.name) >= 0.6) {
    const merged = { ...spec };
    for (const key of ["unit", "salePrice", "purchasePrice", "opening", "hsn", "gstRate"] as const) {
      if (again[key] !== null && again[key] !== "") (merged as Record<string, unknown>)[key] = again[key];
    }
    if (merged.hsn) merged.hsnConfirmed = true;
    return merged;
  }
  return null;
}

async function commitBatchItemSave(
  client: Target,
  intakeId: string,
  action: StockMultiBatchAction,
  itemId: string,
  spec: ItemSpec,
): Promise<StockMultiBatchAction> {
  await applyAction(client, { op: "add_item", spec });
  const saved = action.items.map((row) =>
    row.id === itemId ? { ...refreshBatchItem({ ...row, spec }), status: "saved" as const } : row,
  );
  const next = { ...action, items: saved, focusId: undefined };
  await persistMultiBatch(intakeId, next);
  const msg = spec.hsnSkipped ? batchSavedWithoutHsnMessage(spec.name) : "✅ *" + spec.name + "* stock save ho gaya.";
  await botReply(client, msg, false);
  if (batchAllDone(next.items)) await botReply(client, "✅ Batch poora — sab items process ho gaye.", false);
  return next;
}

async function saveReadyBatchItems(client: Target, intakeId: string, pending: StockIntake): Promise<"handled"> {
  let action = pending.action as StockMultiBatchAction;
  const open = action.items.filter((row) => row.status !== "saved" && row.status !== "cancelled");
  const ready = open.filter((row) => canSaveBatchItem(row.spec));
  for (const row of ready) {
    action = await commitBatchItemSave(client, intakeId, action, row.id, row.spec);
  }
  const stillOpen = action.items.filter((row) => row.status !== "saved" && row.status !== "cancelled");
  const needField = stillOpen.find((row) => !canSaveBatchItem(row.spec));
  if (needField) {
    action = { ...action, focusId: needField.id };
    await persistMultiBatch(intakeId, action);
    await askBatchHsn(client, needField.spec.name);
    const idx = action.items.findIndex((row) => row.id === needField.id);
    await sendStockBatchCard(client, intakeId, action, needField, idx);
    return "handled";
  }
  await persistMultiBatch(intakeId, action);
  if (batchAllDone(action.items)) await botReply(client, "✅ Batch poora — sab items process ho gaye.", false);
  return "handled";
}

async function handleStockMultiBatch(
  client: Target,
  intake: { id: string; parsed: unknown },
  pending: StockIntake,
  body: string,
): Promise<"handled" | "unclear" | "unrelated"> {
  if (!isMultiBatchAction(pending.action)) return "unrelated";
  if (isNegativeCancel(body)) {
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    await botReply(client, "Theek hai, multi-stock entry cancel kar di. Kuch save nahi hua.", false);
    return "handled";
  }
  if (isAffirmativeConfirm(body) || /^(save|confirm)\b/i.test(body.trim())) {
    return saveReadyBatchItems(client, intake.id, pending);
  }
  const btn = parseStockBatchButton(body);
  if (btn && btn.intakeId === intake.id) {
    let action = pending.action;
    const item = action.items.find((row) => row.id === btn.itemId);
    if (!item || item.status === "saved" || item.status === "cancelled") return "handled";
    if (btn.kind === "cancel") {
      action = { ...action, items: action.items.map((row) => (row.id === btn.itemId ? { ...row, status: "cancelled" as const } : row)) };
      await persistMultiBatch(intake.id, action);
      await botReply(client, "❌ *" + item.spec.name + "* cancel — stock me save nahi hoga.", false);
      if (batchAllDone(action.items)) await botReply(client, "Sab items ho gaye (save / cancel). Naya message bhej sakte ho.", false);
      return "handled";
    }
    if (btn.kind === "edit") {
      await botReply(
        client,
        "✏️ *" + item.spec.name + "* badalne ke liye likhiye:\n`qty 50 pcs` · `purchase 400` · `sale 500` · `hsn 9401` · `gst 18`",
        false,
      );
      action.focusId = item.id;
      await persistMultiBatch(intake.id, action);
      return "handled";
    }
    if (btn.kind === "save") {
      if (!canSaveBatchItem(item.spec)) {
        const withPhase = { ...item.spec, hsnPhase: item.spec.hsnPhase || "options" };
        action = {
          ...action,
          focusId: item.id,
          items: action.items.map((row) => (row.id === btn.itemId ? { ...row, spec: withPhase } : row)),
        };
        await persistMultiBatch(intake.id, action);
        await askBatchHsn(client, item.spec.name);
        return "handled";
      }
      await commitBatchItemSave(client, intake.id, action, btn.itemId, item.spec);
      return "handled";
    }
  }

  let action = pending.action;
  const hsnChoice = body.trim();
  if (/^hsn_(manual|category|skip)$/.test(hsnChoice)) {
    const targetId = action.focusId ?? action.items.find((row) => row.status !== "saved" && row.status !== "cancelled")?.id;
    const item = targetId ? action.items.find((row) => row.id === targetId) : undefined;
    if (item && item.status !== "saved" && item.status !== "cancelled") {
      const hsnTurn = applySpecHsnReply({ ...item.spec, hsnPhase: item.spec.hsnPhase || "options" }, hsnChoice);
      if (hsnTurn) {
        const nextItem = refreshBatchItem({ ...item, spec: hsnTurn.spec });
        if (hsnTurn.spec.hsnSkipped && canSaveBatchItem(hsnTurn.spec)) {
          await commitBatchItemSave(client, intake.id, action, targetId!, hsnTurn.spec);
          return "handled";
        }
        action = {
          ...action,
          items: action.items.map((row) => (row.id === targetId ? nextItem : row)),
          focusId: targetId,
        };
        await persistMultiBatch(intake.id, action);
        if (hsnTurn.buttons) {
          await botReplyWithButtons(client, hsnTurn.reply, batchHsnChoiceButtons(), {
            important: false,
            footer: "HSN likhein · Category · Skip HSN & Save",
          });
        } else {
          await botReply(client, hsnTurn.reply, false);
        }
        return "handled";
      }
    }
  }
  const targetId = action.focusId ?? action.items.find((row) => row.status === "needs_hsn")?.id;
  if (!targetId) return "unclear";
  const item = action.items.find((row) => row.id === targetId);
  if (!item || item.status === "saved" || item.status === "cancelled") return "unclear";
  const nextSpec = applyBatchItemEdit(item.spec, body);
  if (!nextSpec) return "unclear";
  const nextItem = refreshBatchItem({ ...item, spec: nextSpec });
  action = {
    ...action,
    items: action.items.map((row) => (row.id === targetId ? nextItem : row)),
    focusId: nextItem.status === "needs_hsn" ? nextItem.id : undefined,
  };
  if (nextSpec.hsnSkipped && canSaveBatchItem(nextSpec)) {
    await commitBatchItemSave(client, intake.id, action, targetId, nextSpec);
    return "handled";
  }
  await persistMultiBatch(intake.id, action);
  const idx = action.items.findIndex((row) => row.id === targetId);
  await sendStockBatchCard(client, intake.id, action, nextItem, idx);
  if (nextItem.status === "needs_hsn" && !canSaveBatchItem(nextSpec)) {
    await askBatchHsn(client, nextSpec.name);
  }
  return "handled";
}

async function offerItem(client: Target, spec: ItemSpec, rows: StockRow[], raw: string) {
  if (!spec.name || isFillerItemName(spec.name)) {
    await startStockIntake(client, { op: "add_item", spec: { ...spec, name: "" } }, raw);
    await botReply(client, "📦 *Naya Item Add Karein*\n\nItem ka naam batao — saath mein rate aur stock bhi likh sakte ho.\n_Example: Cement 250 rs 100 bag_", false);
    return;
  }
  const same = rows.find((row) => normalizeName(row.name) === normalizeName(spec.name));
  if (same) {
    await botReply(client, same.name + " pehle se stock me hai.\n\n" + itemCard(same), false);
    return;
  }
  const near = matchItem(spec.name, lite(rows), 0.9);
  const warn = near.kind === "match" ? "\n\n(Milta-julta item pehle se hai: " + near.item.name + ")" : "";
  const missing = spec.salePrice === null && spec.opening === null ? "\n\nRate aur stock bhi bata sakte ho, jaise: *rate 250, stock 1200 bag*" : "";
  await ask(client, { op: "add_item", spec }, specText(spec) + warn + missing, raw);
}

function aiReady() {
  const settings = aiSettingsFromEnv();
  return aiEnabled(settings) ? settings : null;
}

const aiFetch = (fetchImpl?: FetchLike) => fetchImpl ?? (globalThis.fetch as unknown as FetchLike);

function draftLine(action: StockAction): string {
  switch (action.op) {
    case "add_item":
      return action.spec.name ? specText(action.spec) : "📦 Naya item (naam abhi nahi diya)";
    case "add_item_batch":
      return batchSummaryText(action.category, action.specs);
    case "add_item_multi":
      return action.items.filter((row) => row.status !== "cancelled").map((row) => row.spec.name).join(", ");
    case "move":
      return "📦 " + action.name + ": " + (action.dir === "IN" ? "+" : "−") + action.qty + (action.reason ? " (" + action.reason + ")" : "");
    case "adjust":
      return "🔧 " + action.name + " stock = " + action.target;
    case "set":
      return "✏️ " + action.name + ": " + fieldLabel(action.field) + " → " + (Array.isArray(action.value) ? action.value.join(", ") : String(action.value));
    case "delete_item":
      return "🗑️ " + action.name + " item hatana";
    case "create_items":
      return action.lines.map((line) => "• " + line.name + " " + qtyText(line.qty, line.unit)).join("\n");
  }
}

/** Changes a waiting stock action from a reply, or null when the reply is not a correction. */
async function readPendingEdit(client: Target, action: StockAction, body: string, fetchImpl?: FetchLike): Promise<StockAction | null> {
  const rows = async () => loadRows({ clientId: client.id });
  if (action.op === "add_item") {
    const current = action.spec;
    // Waiting for the name: the reply answers "Item ka naam kya hai?". Container words ("bottles", "box")
    // are the name here, and filler ("bottle mere item ka nam hai") is dropped. Labelled edits keep their reader.
    if (!current.name && !/^(?:ok(?:ay)?\s+)?(?:item\s+)?(?:ka\s+|iska\s+)?(?:unit|rate|price|mrp|stock|qty|quantity|opening|low|min|hsn|gst|purchase|cost|sku|category|pack)\b/i.test(body.trim())) {
      const awaited = readAwaitedItemName(body);
      if (awaited?.name && !isFillerItemName(awaited.name) && !readStockCommand(body, [], new Date())) {
        const spec = applySpecEdit(current, awaited);
        if (spec.name && spec.name.length >= 2 && !isFillerItemName(spec.name)) return { ...action, spec };
      }
    }
    // A natural sentence ("bottoles hai per bottlers 12 rupes and i have 2000 bottols"): name, rate and stock in one go.
    const natural = isNaturalItemSentence(body) && !(await isNewCommand(client, body)) ? readNaturalItem(body) : null;
    if (natural && (natural.salePrice !== undefined || natural.opening !== undefined || natural.purchasePrice !== undefined || natural.lowStock !== undefined || (!current.name && natural.name))) {
      const edit: SpecEdit = { ...natural };
      if (edit.name && current.name && nameScore(edit.name, current.name) < 0.6) delete edit.name;
      if (!current.name || edit.name || edit.salePrice !== undefined || edit.opening !== undefined || edit.purchasePrice !== undefined || edit.lowStock !== undefined || edit.unit) {
        if (Object.keys(edit).length) return { ...action, spec: applySpecEdit(current, edit) };
      }
    }
    // The whole item written again ("Cement 1200kg, 30kg per bag, per bag 250 rupaye"): it replaces the draft's numbers.
    const again = readFreeItem(body);
    if (again) {
      if (current.name && nameScore(again.name, current.name) < 0.8) return null;
      const merged: ItemSpec = { ...current, name: current.name || again.name };
      for (const key of ["unit", "salePrice", "purchasePrice", "opening", "lowStock", "hsn", "gstRate", "sku", "category"] as const) {
        if (again[key] !== null && again[key] !== "") (merged as Record<string, unknown>)[key] = again[key];
      }
      merged.packUnit = again.packUnit;
      merged.packSize = again.packSize;
      merged.ratePer = again.ratePer;
      return { ...action, spec: merged };
    }
    // The draft asked how much a bag holds and the reply is just the number: "30" or "30 kg".
    const size = current.packUnit && !current.packSize ? body.trim().match(/^(\d+(?:\.\d+)?)\s*([a-z]+)?\s*(?:ka|ki|ka hai|hai)?$/i) : null;
    if (size && (!size[2] || unitOf(size[2]) === current.unit)) return { ...action, spec: applySpecEdit(current, { packUnit: current.packUnit, packSize: Number(size[1]), unit: current.unit }) };
    let edit: SpecEdit | null = readSpecEdit(body);
    if (!action.spec.name && !edit) {
      // The draft is waiting for its name: a short reply that is not a command is the name.
      const words = cleanNameWords(body);
      if (words && words.split(" ").length <= 4 && !/\d/.test(words) && !readStockCommand(body, [], new Date()) && !readMoneyCommand(body, new Date())) edit = { name: cleanItemName(words) };
      else if (words && /\d/.test(body)) {
        const command = readStockCommand("item add " + body, [], new Date());
        if (command?.kind === "add_item" && command.spec.name) edit = { ...command.spec, name: command.spec.name };
      }
    }
    if (!edit) {
      // A clear stock command ("cement 300 kg aaya") is a new request, not a correction of the waiting item.
      const clear = readStockCommand(body, lite(await rows()), new Date());
      if (clear && (clear.kind === "move" || clear.kind === "adjust" || clear.kind === "set")) return null;
      const settings = aiReady();
      const wsCtx = settings ? await buildWorkspaceAiContext(client.id, client.workspaceId, body, { fetchImpl }) : undefined;
      const ai = settings ? await readStockEditWithAi(body, draftLine(action), settings, aiFetch(fetchImpl), wsCtx) : null;
      if (ai?.correction) {
        edit = {};
        if (ai.name) edit.name = cleanItemName(cleanNameWords(ai.name));
        if (ai.unit && unitOf(ai.unit)) edit.unit = unitOf(ai.unit);
        const packUnit = unitOf(ai.packUnit ?? "");
        if (packUnit && ai.packSize) {
          edit.packUnit = packUnit;
          edit.packSize = ai.packSize;
        }
        if (ai.openUnit && unitOf(ai.openUnit)) edit.openUnit = unitOf(ai.openUnit);
        if (ai.ratePer && (ai.salePrice !== null || ai.purchasePrice !== null)) edit.rateUnit = ai.ratePer === "pack" ? action.spec.packUnit || packUnit : action.spec.unit;
        if (ai.salePrice !== null) edit.salePrice = ai.salePrice;
        if (ai.purchasePrice !== null) edit.purchasePrice = ai.purchasePrice;
        if (ai.opening !== null) edit.opening = ai.opening;
        if (ai.lowStock !== null) edit.lowStock = ai.lowStock;
        if (!Object.keys(edit).length) edit = null;
      }
    }
    if (!edit && !current.name) {
      // Waiting for the name: a sentence the rules missed goes to the model.
      const settings = aiReady();
      const useAi = Boolean(settings) && !(await isNewCommand(client, body));
      const wsCtx = useAi ? await buildWorkspaceAiContext(client.id, client.workspaceId, body, { fetchImpl }) : undefined;
      const ai = useAi && settings ? await readStockDraftReplyWithAi(body, draftLine(action), settings, aiFetch(fetchImpl), wsCtx) : null;
      if (ai && ai.action === "edit") {
        edit = {};
        if (ai.name) edit.name = cleanItemName(cleanNameWords(ai.name));
        if (ai.unit && unitOf(ai.unit)) edit.unit = unitOf(ai.unit);
        if (ai.saleRate !== undefined) edit.salePrice = ai.saleRate;
        if (ai.openingQty !== undefined) edit.opening = ai.openingQty;
        if (ai.minStock !== undefined) edit.lowStock = ai.minStock;
        if (!Object.keys(edit).length) edit = null;
      }
    }
    if (!edit) return null;
    if (edit.name !== undefined && edit.name.length < 2) return null;
    // "nam" / "naam" alone is never the item's name.
    if (!action.spec.name && edit.name !== undefined && isFillerItemName(edit.name)) return null;
    const spec = applySpecEdit(action.spec, edit);
    return { ...action, spec };
  }
  const value = body.trim();
  const number = value.match(/(\d+(?:\.\d+)?)/);
  if (action.op === "move") {
    const qty = value.match(/^(?:qty|quantity|stock|count)?\s*(\d+(?:\.\d+)?)\s*[a-z]*\s*(?:aaya|gaya|hai|karo|kar do)?$/i) ?? value.match(/^(?:qty|quantity)\s*(?:hai|=|:)?\s*(\d+(?:\.\d+)?)/i);
    if (qty) return { ...action, qty: Number(qty[1]) };
    const reason = value.match(/^(?:reason|wajah)\s*(?:hai|=|:)?\s*(.+)$/i);
    if (reason) return { ...action, reason: reason[1]!.slice(0, 120) };
    const other = value.match(/^(?:item\s+)?(.+?)\s*(?:hai|karo|kar do)?$/i);
    if (other && !number) {
      const found = matchItem(cleanNameWords(other[1]!) || other[1]!, lite(await rows()));
      if (found.kind === "match") return { ...action, itemId: found.item.id, name: found.item.name };
    }
    return null;
  }
  if (action.op === "adjust") {
    const target = value.match(/^(?:stock|qty|adjust)?\s*(\d+(?:\.\d+)?)\s*[a-z]*\s*(?:hai|karo|kar do|rakho)?$/i);
    if (target) return { ...action, target: Number(target[1]) };
    return null;
  }
  if (action.op === "set") {
    if (action.field === "name") {
      const edit = readSpecEdit(value);
      if (edit?.name) return { ...action, value: edit.name };
    }
    if (number && typeof action.value === "number") {
      const only = value.replace(/\b(rate|price|hai|karo|kar do|rs\.?|₹|low|stock|level|gst|%)\b/gi, " ").trim();
      if (/^\d+(?:\.\d+)?$/.test(only)) return { ...action, value: Number(only) };
    }
    if (action.field === "unit" && unitOf(value.replace(/\b(unit|hai|karo)\b/gi, "").trim())) return { ...action, value: unitOf(value.replace(/\b(unit|hai|karo)\b/gi, "").trim()) };
    return null;
  }
  return null;
}

async function showPending(client: Target, action: StockAction, preface: string) {
  const lead = preface ? preface + "\n\n" : "";
  if (action.op === "add_item" && !action.spec.name) {
    await botReply(client, lead + "Item ka naam kya hai?", false);
    return;
  }
  if (action.op === "add_item" && stockDraftStep(action.spec, false) === "hsn") {
    const asked = nextHsnQuestion(specHsnFields(action.spec), action.spec.name);
    const text = lead + (asked?.text || hsnAskText(action.spec.name));
    if (asked?.field === "hsnUnknown") {
      await botReplyWithButtons(client, text, [...HSN_BUTTONS], { important: false, footer: "Button dabayein ya option likhein" });
      return;
    }
    await botReply(client, text, false);
    return;
  }
  await botReply(client, lead + draftLine(action) + ASK_SAVE, false);
}

/**
 * A reply while a stock change waits: haan saves, cancel drops it. A correction changes the
 * waiting draft and shows it again. Anything else is reported back as false, and the caller
 * drops the draft only when the message is a new command.
 */
export async function handleStockIntake(client: Target, intake: { id: string; parsed: unknown }, body: string, fetchImpl?: FetchLike): Promise<"handled" | "unrelated" | "unclear"> {
  const pending = intake.parsed as StockIntake;
  if (isMultiBatchAction(pending.action)) {
    const multi = await handleStockMultiBatch(client, intake, pending, body);
    if (multi === "unclear") {
      const action = pending.action as StockMultiBatchAction;
      const need = action.items.find((row) => row.status !== "saved" && row.status !== "cancelled" && !canSaveBatchItem(row.spec));
      if (need) {
        await botReply(client, "_Pehle is batch ko poora karein — naya item alag se mat shuru karein._", false);
        await askBatchHsn(client, need.spec.name);
      } else {
        await botReply(client, "Har item par *Save Stock* dabayein, ya missing detail likhiye (jaise `hsn 9401`).", false);
      }
      return "handled";
    }
    return multi;
  }
  if (isNegativeCancel(body)) {
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    await botReply(client, pending.action.op === "create_items" ? "Theek hai, items stock me nahi jode. Bill save hai." : "Theek hai, cancel kar diya. Kuch save nahi hua.", false);
    return "handled";
  }
  if (pending.action.op === "add_item" && stockDraftStep(pending.action.spec, false) === "hsn") {
    const hsnTurn = applySpecHsnReply(pending.action.spec, body);
    if (hsnTurn) {
      const next = { ...pending, action: { ...pending.action, spec: hsnTurn.spec } };
      await prisma.intake.update({
        where: { id: intake.id },
        data: { parsed: JSON.parse(JSON.stringify(next)), status: stockDraftStep(hsnTurn.spec, false) === "confirm" ? "CONFIRM" : "ASKING", expiresAt: new Date(Date.now() + INTAKE_MS) },
      });
      await showPending(client, next.action, hsnTurn.reply);
      return "handled";
    }
  }
  if (isAffirmativeConfirm(body)) {
    if (pending.action.op === "add_item_batch") {
      const claimed = await prisma.intake.updateMany({ where: { id: intake.id, status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "POSTED" } });
      if (claimed.count === 0) return "handled";
      const parts: string[] = [];
      for (const spec of pending.action.specs) {
        parts.push(await applyAction(client, { op: "add_item", spec }));
      }
      await botReply(client, parts.join("\n\n"), false);
      return "handled";
    }
    if (pending.action.op === "add_item" && !pending.action.spec.name) {
      await botReply(client, "Pehle item ka naam bataiye, jaise: *Cement*", false);
      return "handled";
    }
    if (pending.action.op === "add_item" && pending.action.spec.packUnit && !pending.action.spec.packSize) {
      const { packUnit, unit } = pending.action.spec;
      await botReply(client, "Pehle bataiye 1 " + packUnit + " me kitna " + unit + " hota hai, jaise: *30 " + unit + " ka " + packUnit + "*", false);
      return "handled";
    }
    if (pending.action.op === "add_item" && stockDraftStep(pending.action.spec, false) !== "confirm") {
      await showPending(client, pending.action, "Pehle ye details chahiye.");
      return "handled";
    }
    const claimed = await prisma.intake.updateMany({ where: { id: intake.id, status: { in: ["CONFIRM", "ASKING"] } }, data: { status: "POSTED" } });
    if (claimed.count === 0) return "handled";
    await botReply(client, await applyAction(client, pending.action));
    return "handled";
  }
  // AI-first follow-up NLU: while a new-item draft waits, Claude reads the natural-language reply into JSON
  // fields. Exact control words (haan / cancel / skip / buttons) keep their own handling. Regex is the fallback.
  if (
    pending.action.op === "add_item" &&
    !isAffirmativeConfirm(body) &&
    !isNegativeCancel(body) &&
    !matchExactControlCommand(body) &&
    !/^\s*(skip|chhodo|chod do|rehne do)\s*$/i.test(body) &&
    !/^(?:ok(?:ay)?\s+)?(?:item\s+)?(?:ka\s+|iska\s+)?(?:unit|naam|name|rate|price|mrp|stock|qty|quantity|opening|low|min|hsn|gst|purchase|cost|sku|category|pack)\b/i.test(body.trim()) &&
    aiReady()
  ) {
    const spec = pending.action.spec;
    const ai = await extractStockFollowUpWithAI(
      {
        message: body,
        draft: { name: spec.name, unit: spec.unit, rate: spec.salePrice, opening_stock: spec.opening },
        missingField: spec.name ? "none (waiting for confirmation)" : "item_name",
      },
      { fetchImpl },
    ).catch(() => null);
    if (ai) {
      if (ai.intent === "cancel") {
        await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
        await botReply(client, "Theek hai, cancel kar diya. Kuch save nahi hua.", false);
        return "handled";
      }
      if (ai.intent === "switch_topic" && (await isNewCommand(client, body))) {
        await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
        return "unrelated";
      }
      if (ai.intent === "fill_fields") {
        const edit: SpecEdit = {};
        if (ai.item_name) edit.name = ai.item_name;
        if (ai.rate !== null && ai.rate > 0) edit.salePrice = ai.rate;
        if (ai.opening_stock !== null) edit.opening = ai.opening_stock;
        const unit = ai.unit ? unitOf(ai.unit) : "";
        // "bottles" as the name does not make the unit "bottle": the unit changes only when the reply says a
        // different unit word, or the name is not itself a container word.
        const nameWord = (edit.name ?? spec.name).trim();
        const qtyWithUnit = new RegExp("\\d\\s*" + unit.slice(0, 3), "i").test(body);
        const unitIsJustTheName = Boolean(unit) && !/\s/.test(nameWord) && unitOf(nameWord) === unit && !qtyWithUnit;
        if (unit && !unitIsJustTheName) edit.unit = unit;
        if (ai.pack_unit && ai.pack_size && unitOf(ai.pack_unit)) {
          edit.packUnit = unitOf(ai.pack_unit);
          edit.packSize = ai.pack_size;
        }
        if (edit.name && isFillerItemName(edit.name)) delete edit.name;
        const nextSpec = applySpecEdit(spec, edit);
        if (Object.keys(edit).length && nextSpec.name && !isFillerItemName(nextSpec.name)) {
          await prisma.intake.update({
            where: { id: intake.id },
            data: { parsed: JSON.parse(JSON.stringify({ ...pending, action: { ...pending.action, spec: nextSpec } })), expiresAt: new Date(Date.now() + INTAKE_MS) },
          });
          const rows = await loadRows({ clientId: client.id });
          const same = rows.find((row) => normalizeName(row.name) === normalizeName(nextSpec.name));
          if (same) {
            await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
            await botReply(client, same.name + " pehle se stock me hai.\n\n" + itemCard(same), false);
            return "handled";
          }
          await showPending(client, { ...pending.action, spec: nextSpec }, spec.name ? "✏️ Badal diya." : "");
          return "handled";
        }
      }
      // confirm / chat / nothing usable: never save from here; the rules below answer again.
    }
  }
  if (pending.action.op !== "create_items" && pending.action.op !== "delete_item") {
    const edited = await readPendingEdit(client, pending.action, body, fetchImpl);
    if (edited) {
      await prisma.intake.update({ where: { id: intake.id }, data: { parsed: JSON.parse(JSON.stringify({ ...pending, action: edited })), expiresAt: new Date(Date.now() + INTAKE_MS) } });
      if (edited.op === "add_item" && edited.spec.name) {
        const rows = await loadRows({ clientId: client.id });
        const same = rows.find((row) => normalizeName(row.name) === normalizeName(edited.spec.name));
        if (same) {
          await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
          await botReply(client, same.name + " pehle se stock me hai.\n\n" + itemCard(same), false);
          return "handled";
        }
      }
      // "Badal diya" only when a draft that was already shown for confirmation is changed, not when the
      // owner is answering "Item ka naam kya hai?" for the first time.
      const firstFill = pending.action.op === "add_item" && !pending.action.spec.name;
      await showPending(client, edited, firstFill ? "" : "✏️ Badal diya.");
      return "handled";
    }
  }
  if (await isNewCommand(client, body)) {
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    return "unrelated";
  }
  await botReply(client, "Ye samajh nahi aaya, isliye draft waisa hi rakha hai.\nBadalne ke liye likhiye, jaise: *naam Cement* · *rate 260* · *stock 1000* · *unit bag*\n\n" + draftLine(pending.action) + ASK_SAVE, false);
  return "unclear";
}

/** Whether a message that is not an answer to the waiting draft starts something new. */
async function isNewCommand(client: Target, body: string): Promise<boolean> {
  const rows = await loadRows({ clientId: client.id });
  if (readStockCommand(body, lite(rows), new Date())) return true;
  if (readMoneyCommand(body, new Date())) return true;
  if (/\d/.test(body) && /\b(aaya|aaye|aayi|aya|aa gaya|gaya|gaye|nikla|bika|kharab|mila)\b/i.test(body)) return true;
  const items = lite(rows);
  if (/^\s*\d/.test(body) && items.some((item) => [item.name, ...item.aliases].some((name) => normalizeName(body).includes(normalizeName(name))))) return true;
  if (/^\s*(help|madad|menu|cancel|sale|purchase|payment|receipt|pdf|report|summary|kharcha|income|expense|client|party|balance|outstanding|gst|bank|bill|invoice)\b|\b(sale|purchase|becha|khareeda|report|pdf bhejo)\b/i.test(body)) return true;
  return /\d{3,}|₹|\brs\b/i.test(body) && /\b(sale|purchase|ko|se|mila|diya|aaya|kharcha|paid)\b/i.test(body);
}

async function applyAction(client: Target, action: StockAction): Promise<string> {
  switch (action.op) {
    case "add_item_batch":
      return "Batch save is handled from the waiting draft, not applyAction.";
    case "add_item_multi":
      return "Multi batch save is per-item via buttons.";
    case "add_item": {
      const spec = action.spec;
      const clash = await prisma.stockItem.findFirst({ where: { clientId: client.id, name: { equals: spec.name, mode: "insensitive" } } });
      if (clash) return clash.name + " pehle se stock me hai.";
      await prisma.stockItem.create({ data: { workspaceId: client.workspaceId, clientId: client.id, ...specData(spec) } });
      await recordTrainingExample({
        workspaceId: client.workspaceId,
        clientId: client.id,
        flow: "stock",
        intent: "add_item",
        userMessage: spec.name,
        verifiedOutput: {
          intent: "add_item",
          name: spec.name,
          unit: spec.unit,
          sale_price: spec.salePrice,
          purchase_price: spec.purchasePrice,
          opening_stock: spec.opening,
          pack_unit: spec.packUnit ?? null,
          pack_size: spec.packSize ?? null,
        },
      });
      const rows = await loadRows({ clientId: client.id, name: spec.name });
      return "✅ Item add ho gaya.\n\n" + itemCard(rows[0]!);
    }
    case "move": {
      const item = await prisma.stockItem.findFirst({ where: { id: action.itemId, clientId: client.id } });
      if (!item) return "Ye item ab stock me nahi hai.";
      const price = action.rate ?? Number(action.dir === "IN" ? item.purchasePrice : item.salePrice);
      const info = packOf(item);
      await prisma.stockMovement.create({
        data: { workspaceId: client.workspaceId, clientId: client.id, itemId: item.id, type: action.dir, qty: action.dir === "IN" ? action.qty : -action.qty, rate: price || 0, moveDate: action.date, reason: action.reason, source: "WHATSAPP" },
      });
      if (action.dir === "IN" && action.rate && !Number(item.purchasePrice)) await prisma.stockItem.update({ where: { id: item.id }, data: { purchasePrice: action.rate } });
      const now = await currentOf(item.id);
      const alert = action.dir === "OUT" && (isLow(now, Number(item.lowStock)) || now <= 0) ? lowAlert([{ name: item.name, current: now, lowStock: Number(item.lowStock), ...info }]) : "";
      return "✅ " + item.name + " " + (action.dir === "IN" ? "+" : "−") + qtyText(action.qty, info) + ". Ab stock: *" + qtyText(now, info) + "*" + alert + "\nGalti ho to: undo";
    }
    case "adjust": {
      const item = await prisma.stockItem.findFirst({ where: { id: action.itemId, clientId: client.id } });
      if (!item) return "Ye item ab stock me nahi hai.";
      const before = await currentOf(item.id);
      const diff = round3(action.target - before);
      if (diff !== 0) {
        await prisma.stockMovement.create({ data: { workspaceId: client.workspaceId, clientId: client.id, itemId: item.id, type: "ADJUST", qty: diff, rate: item.purchasePrice, moveDate: action.date, reason: action.reason, source: "WHATSAPP" } });
      }
      return "✅ " + item.name + " ka stock ab *" + qtyText(action.target, packOf(item)) + "* hai (" + (diff > 0 ? "+" : "") + qtyText(diff, item.unit) + ").\nGalti ho to: undo";
    }
    case "set": {
      const item = await prisma.stockItem.findFirst({ where: { id: action.itemId, clientId: client.id } });
      if (!item) return "Ye item ab stock me nahi hai.";
      if (action.field === "name") {
        const clash = await prisma.stockItem.findFirst({ where: { clientId: client.id, name: { equals: String(action.value), mode: "insensitive" }, id: { not: item.id } } });
        if (clash) return String(action.value) + " naam ka item pehle se hai.";
      }
      if (action.field === "pack") {
        const [packUnit, size, unit] = String(action.value).split("|");
        const packSize = Number(size);
        if (!packUnit || !(packSize > 0)) return "Pack ka size samajh nahi aaya.";
        const inPacks = item.unit === packUnit;
        await prisma.$transaction(async (tx) => {
          if (inPacks) {
            // Stock was counted in these packs: the same stock in the base unit is packSize times as many.
            await tx.$executeRaw`UPDATE "StockMovement" SET qty = qty * ${packSize} WHERE "itemId" = ${item.id}`;
            await tx.stockItem.update({ where: { id: item.id }, data: { openingStock: Number(item.openingStock) * packSize, lowStock: Number(item.lowStock) * packSize } });
          }
          await tx.stockItem.update({ where: { id: item.id }, data: { packUnit, packSize, unit: unit || item.unit, ratePer: inPacks ? "pack" : item.ratePer } });
        });
      } else if (action.field === "salePrice" || action.field === "purchasePrice") {
        const info = packOf(item);
        const per = action.per ?? "";
        const next: PackInfo = { ...info, ratePer: hasPack(info) && per === info.packUnit ? "pack" : hasPack(info) && per === info.unit ? "unit" : info.ratePer };
        const data: Record<string, number | string> = { [action.field]: rateToItem(Number(action.value), per, next) };
        if (next.ratePer !== info.ratePer) {
          // The other rate keeps its value, now per pack or per unit.
          const other = action.field === "salePrice" ? "purchasePrice" : "salePrice";
          const rate = Number(item[other]);
          data[other] = round2(next.ratePer === "pack" ? rate * info.packSize! : rate / info.packSize!);
          data.ratePer = next.ratePer!;
        }
        await prisma.stockItem.update({ where: { id: item.id }, data });
      } else {
        const value = action.field === "aliases" ? [...new Set([...item.aliases, ...(action.value as string[])])] : action.value;
        await prisma.stockItem.update({ where: { id: item.id }, data: { [action.field]: value } });
      }
      const rows = await loadRows({ id: item.id });
      return "✅ Badal diya.\n\n" + itemCard(rows[0]!);
    }
    case "delete_item": {
      const deleted = await prisma.stockItem.deleteMany({ where: { id: action.itemId, clientId: client.id } });
      return deleted.count ? "🗑️ " + action.name + " item hata diya." : "Ye item pehle hi hat chuka hai.";
    }
    case "create_items": {
      const voucher = await prisma.voucherDraft.findFirst({ where: { id: action.voucherId, clientId: client.id }, select: { id: true } });
      const sale = action.kind === "SALES";
      const parts: string[] = [];
      for (const line of action.lines) {
        let item = await prisma.stockItem.findFirst({ where: { clientId: client.id, name: { equals: line.name, mode: "insensitive" } } });
        if (!item) {
          item = await prisma.stockItem.create({
            data: {
              workspaceId: client.workspaceId,
              clientId: client.id,
              name: line.name,
              unit: line.unit || "pcs",
              gstRate: line.gstRate ?? 0,
              salePrice: sale && line.rate ? line.rate : 0,
              purchasePrice: !sale && line.rate ? line.rate : 0,
            },
          });
        }
        if (voucher) {
          await prisma.stockMovement.create({
            data: { workspaceId: client.workspaceId, clientId: client.id, itemId: item.id, type: sale ? "SALE" : "PURCHASE", qty: sale ? -line.qty : line.qty, rate: line.rate ?? 0, moveDate: action.date, voucherId: voucher.id, source: "WHATSAPP" },
          });
        }
        parts.push("• " + item.name + ": " + qtyText(await currentOf(item.id), packOf(item)));
      }
      return "✅ " + action.lines.length + (action.lines.length === 1 ? " item" : " items") + " stock me jode:\n" + parts.join("\n") + (sale ? "\n\n(Sale se pehle ka stock nahi tha, isliye kuch items minus me ho sakte hain. Sahi karne ke liye: stock adjust <item> <qty>)" : "");
    }
  }
}

function specData(spec: ItemSpec) {
  return {
    name: cleanItemName(spec.name),
    modelName: (spec.modelName || "").trim().slice(0, 120),
    unit: spec.unit || "pcs",
    packUnit: spec.packUnit && spec.packSize ? spec.packUnit : "",
    packSize: spec.packUnit && spec.packSize ? spec.packSize : 0,
    ratePer: spec.packUnit && spec.packSize && spec.ratePer === "pack" ? "pack" : "unit",
    salePrice: spec.salePrice ?? 0,
    purchasePrice: spec.purchasePrice ?? 0,
    openingStock: spec.opening ?? 0,
    lowStock: spec.lowStock ?? 0,
    hsn: spec.hsn,
    gstRate: spec.gstRate ?? 0,
    sku: spec.sku,
    category: spec.category,
    aliases: spec.aliases,
  };
}

// ---------- web app ----------

export type StockFilters = { clientId?: string; q?: string; category?: string; status?: string; from?: string; to?: string };

async function scopedClients(workspaceId: string, viewer: Viewer) {
  return prisma.client.findMany({ where: clientScope(workspaceId, viewer), orderBy: { name: "asc" }, select: { id: true, name: true } });
}

function assertCanWrite(viewer: Viewer) {
  if (viewer.role === "CLIENT") throw new ChatError("Only your accountant can change stock here.", 403);
}

async function scopedItem(workspaceId: string, viewer: Viewer, id: string) {
  const item = await prisma.stockItem.findFirst({ where: { id, workspaceId, client: clientScope(workspaceId, viewer) } });
  if (!item) throw new ChatError("Item not found.", 404);
  return item;
}

export async function listStock(workspaceId: string, viewer: Viewer, filters: StockFilters) {
  const clients = await scopedClients(workspaceId, viewer);
  const clientId = filters.clientId && clients.some((client) => client.id === filters.clientId) ? filters.clientId : clients.length === 1 ? clients[0]!.id : "";
  const names = new Map(clients.map((client) => [client.id, client.name]));
  const all = await loadRows({ workspaceId, client: clientScope(workspaceId, viewer), ...(clientId ? { clientId } : {}) });
  const q = normalizeName(filters.q ?? "");
  const rows = all.filter(
    (row) =>
      (!q || normalizeName([row.name, row.sku, row.hsn, row.category, ...row.aliases].join(" ")).includes(q)) &&
      (!filters.category || row.category === filters.category) &&
      (filters.status === "low" ? row.low || row.current <= 0 : filters.status === "out" ? row.current <= 0 : filters.status === "in" ? row.current > 0 : true),
  );
  const today = indiaDate(new Date());
  const from = filters.from || today.slice(0, 8) + "01";
  const to = filters.to || today;
  const moves = all.length
    ? await prisma.stockMovement.findMany({ where: { itemId: { in: all.map((row) => row.id) }, moveDate: { lte: to } }, select: { itemId: true, type: true, qty: true, rate: true, moveDate: true } })
    : [];
  const summary = movementSummary(rows, moves.map(toMoveRow), from, to);
  return {
    clients,
    clientId,
    canEdit: viewer.role !== "CLIENT",
    units: UNIT_LIST,
    categories: [...new Set(all.map((row) => row.category).filter(Boolean))].sort(),
    range: { from, to },
    totals: stockValue(rows),
    items: rows.map((row) => ({ ...row, clientId: row.clientId, clientName: names.get(row.clientId) ?? "" })),
    summary,
    movers: movers(summary),
  };
}

export async function itemLedger(workspaceId: string, viewer: Viewer, id: string) {
  const item = await scopedItem(workspaceId, viewer, id);
  const [row] = await loadRows({ id: item.id });
  const moves = await prisma.stockMovement.findMany({
    where: { itemId: item.id },
    orderBy: [{ moveDate: "asc" }, { createdAt: "asc" }],
    include: { voucher: { select: { id: true, voucherNumber: true, partyLedger: true } } },
    take: 5000,
  });
  let balance = Number(item.openingStock);
  const ledger = moves.map((move) => {
    balance = round3(balance + Number(move.qty));
    return {
      id: move.id,
      date: move.moveDate,
      type: move.type,
      label: moveLabel(move.type),
      qty: Number(move.qty),
      rate: Number(move.rate),
      balance,
      reason: move.reason,
      source: move.source,
      voucher: move.voucher ? { id: move.voucher.id, number: move.voucher.voucherNumber, party: move.voucher.partyLedger } : null,
    };
  });
  return { item: row!, opening: Number(item.openingStock), ledger: ledger.reverse(), canEdit: viewer.role !== "CLIENT" };
}

export type ItemInput = {
  clientId: string;
  name: string;
  unit: string;
  packUnit?: string;
  packSize?: number;
  ratePer?: "unit" | "pack";
  aliases?: string[];
  hsn?: string;
  gstRate?: number;
  purchasePrice?: number;
  salePrice?: number;
  openingStock?: number;
  lowStock?: number;
  sku?: string;
  category?: string;
};

/** A pack needs a name and a size; without both the item has no pack. */
function cleanPack(input: { unit: string; packUnit?: string; packSize?: number; ratePer?: "unit" | "pack" }) {
  const packUnit = unitOf(input.packUnit ?? "") || (input.packUnit ?? "").trim().toLowerCase().slice(0, 12);
  const unit = unitOf(input.unit) || input.unit.trim().toLowerCase();
  if (!packUnit || !input.packSize || input.packSize <= 0 || packUnit === unit) return { packUnit: "", packSize: 0, ratePer: "unit" };
  return { packUnit, packSize: round3(input.packSize), ratePer: input.ratePer === "unit" ? "unit" : "pack" };
}

function cleanItem(input: Omit<ItemInput, "clientId">) {
  const name = cleanItemName(input.name);
  if (name.length < 2) throw new ChatError("Item name is too short.", 400);
  return {
    name,
    unit: unitOf(input.unit) || input.unit.trim().toLowerCase().slice(0, 12) || "pcs",
    ...cleanPack(input),
    aliases: [...new Set((input.aliases ?? []).map((alias) => alias.trim()).filter((alias) => alias.length >= 2))].slice(0, 20),
    hsn: (input.hsn ?? "").replace(/\D/g, "").slice(0, 8),
    gstRate: input.gstRate ?? 0,
    purchasePrice: round2(input.purchasePrice ?? 0),
    salePrice: round2(input.salePrice ?? 0),
    openingStock: round3(input.openingStock ?? 0),
    lowStock: round3(input.lowStock ?? 0),
    sku: (input.sku ?? "").trim().toUpperCase().slice(0, 30),
    category: cleanItemName(input.category ?? ""),
  };
}

export async function createItem(workspaceId: string, viewer: Viewer, input: ItemInput) {
  assertCanWrite(viewer);
  const client = await prisma.client.findFirst({ where: { id: input.clientId, ...clientScope(workspaceId, viewer) }, select: { id: true } });
  if (!client) throw new ChatError("Client not found.", 404);
  const data = cleanItem(input);
  const clash = await prisma.stockItem.findFirst({ where: { clientId: client.id, name: { equals: data.name, mode: "insensitive" } } });
  if (clash) throw new ChatError(clash.name + " already exists.", 409);
  const item = await prisma.stockItem.create({ data: { ...data, workspaceId, clientId: client.id, createdById: viewer.userId } });
  return { id: item.id };
}

export async function updateItem(workspaceId: string, viewer: Viewer, id: string, input: Omit<ItemInput, "clientId">) {
  assertCanWrite(viewer);
  const item = await scopedItem(workspaceId, viewer, id);
  const data = cleanItem(input);
  const clash = await prisma.stockItem.findFirst({ where: { clientId: item.clientId, name: { equals: data.name, mode: "insensitive" }, id: { not: id } } });
  if (clash) throw new ChatError(clash.name + " already exists.", 409);
  await prisma.stockItem.update({ where: { id }, data });
  return { id };
}

export async function deleteItem(workspaceId: string, viewer: Viewer, id: string) {
  assertCanWrite(viewer);
  await scopedItem(workspaceId, viewer, id);
  await prisma.stockItem.delete({ where: { id } });
  return { ok: true };
}

export async function moveStock(workspaceId: string, viewer: Viewer, id: string, input: { type: "IN" | "OUT" | "ADJUST"; qty: number; unit?: string; rate?: number; date: string; reason?: string }) {
  assertCanWrite(viewer);
  const item = await scopedItem(workspaceId, viewer, id);
  const current = await currentOf(item.id);
  const info = packOf(item);
  const unit = unitOf(input.unit ?? "") || (input.unit ?? "").trim().toLowerCase();
  const written = toItemQty(input.qty, unit, info);
  if (written === null) throw new ChatError(input.unit + " cannot be converted to " + item.unit + " for this item. Set the pack size first.", 400);
  const qty = input.type === "ADJUST" ? round3(written - current) : input.type === "IN" ? round3(written) : -round3(written);
  if (qty === 0) return { id: "", current };
  const rate = input.rate !== undefined ? rateToItem(input.rate, unit, info) : Number(input.type === "OUT" ? item.salePrice : item.purchasePrice);
  const move = await prisma.stockMovement.create({
    data: { workspaceId, clientId: item.clientId, itemId: item.id, type: input.type, qty, rate: rate || 0, moveDate: input.date, reason: (input.reason ?? "").trim().slice(0, 120), source: "MANUAL", createdById: viewer.userId },
  });
  return { id: move.id, current: round3(current + qty) };
}

/** Removes a manual movement. Invoice movements go away only with their invoice. */
export async function deleteMovement(workspaceId: string, viewer: Viewer, itemId: string, moveId: string) {
  assertCanWrite(viewer);
  await scopedItem(workspaceId, viewer, itemId);
  const move = await prisma.stockMovement.findFirst({ where: { id: moveId, itemId } });
  if (!move) throw new ChatError("Entry not found.", 404);
  if (move.voucherId) throw new ChatError("This entry comes from an invoice. Delete or undo the invoice in Books instead.", 409);
  await prisma.stockMovement.delete({ where: { id: moveId } });
  return { ok: true };
}

export async function exportStock(workspaceId: string, viewer: Viewer, format: "csv" | "xlsx", filters: StockFilters) {
  const data = await listStock(workspaceId, viewer, filters);
  const header = ["Item", "Unit", "Pack", "Current stock", "Purchase rate", "Stock value", "Sale rate", "Low stock level", "Status", "HSN", "GST %", "SKU", "Category", "Client"];
  const rows = data.items.map((row) => [row.name, row.unit, row.packUnit && row.packSize ? "1 " + row.packUnit + " = " + row.packSize + " " + row.unit : "", row.current, row.purchasePrice, row.value, row.salePrice, row.lowStock, row.current <= 0 ? "Out" : row.low ? "Low" : "OK", row.hsn, row.gstRate, row.sku, row.category, row.clientName]);
  const name = "stock-" + indiaDate(new Date());
  if (format === "csv") {
    const lines = [header, ...rows, [], ["Total value", "", "", "", "", data.totals.value]];
    return { mime: "text/csv", filename: name + ".csv", body: lines.map((row) => row.map((cell) => '"' + String(cell).replaceAll('"', '""') + '"').join(",")).join("\n") };
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header, ...rows, [], ["Total value", "", "", "", "", data.totals.value]]), "Stock");
  const movement = [
    ["Period", dmy(data.range.from) + " to " + dmy(data.range.to)],
    [],
    ["Item", "Unit", "Opening", "Purchased", "Sold", "Stock in", "Stock out", "Adjusted", "Closing", "Sales value"],
    ...data.summary.map((row) => [row.name, row.unit, row.opening, row.purchased, row.sold, row.manualIn, row.manualOut, row.adjusted, row.closing, row.soldValue]),
  ];
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(movement), "Movement");
  const body = XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
  return { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", filename: name + ".xlsx", body };
}
