import "server-only";

import type { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { amountChange, isDeleteReply } from "@/lib/desk/quoted";
import { applyEdits, dmy, readEdits, type MoneyDraft } from "@/lib/money/parse";
import { allCategories, normalizeMode, type MoneyType } from "@/lib/money/categories";
import { rowText } from "@/lib/money/report";
import { botReply } from "@/server/bot-reply";
import { handleCustomerText } from "@/server/customer-flow";

type Client = { id: string; workspaceId: string; phone: string; name: string };

const EDIT_HELP = "Badalne ke liye likhiye, jaise: *amount 500 karo*. Hatane ke liye: *delete*.";

function money(value: number | string | Prisma.Decimal): string {
  return "₹" + Number(value).toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

/**
 * The customer replied to (quoted) an earlier message. When that message is a bot message about an
 * entry or a waiting question, act on exactly that one. Returns false to handle the text normally.
 */
export async function handleQuotedReply(workspaceId: string, clientId: string, quotedWaMessageId: string, body: string): Promise<boolean> {
  const client = await prisma.client.findFirst({ where: { id: clientId, workspaceId } });
  if (!client) return false;
  const quoted = await prisma.message.findFirst({ where: { clientId, waMessageId: quotedWaMessageId } });
  if (!quoted || quoted.direction !== "OUTBOUND" || !quoted.refKind || !quoted.refId) return false;

  switch (quoted.refKind) {
    case "intake":
      return quotedIntake(client, quoted.refId, body);
    case "money":
      return quotedMoney(client, quoted.refId, body);
    case "voucher":
      return quotedVoucher(client, quoted.refId, body);
    case "stockMove":
      return quotedStockMove(client, quoted.refId, body);
    case "stockItem":
      return quotedStockItem(client, quoted.refId, body);
    default:
      return false;
  }
}

/** A reply to a question or summary the bot showed before saving. */
async function quotedIntake(client: Client, intakeId: string, body: string): Promise<boolean> {
  const intake = await prisma.intake.findFirst({ where: { id: intakeId, clientId: client.id } });
  if (!intake) return false;
  if (intake.status === "POSTED") {
    // The summary was confirmed later; point at the entry that was saved from it.
    const saved = await savedFromIntake(client.id, intake.updatedAt);
    if (!saved) {
      await botReply(client, "Ye entry pehle hi save ho chuki hai. Badalne ya hatane ke liye save hone wale message pe reply kijiye.", false);
      return true;
    }
    if (saved.kind === "money") return quotedMoney(client, saved.id, body, true);
    if (saved.kind === "voucher") return quotedVoucher(client, saved.id, body, true);
    return false;
  }
  const open = (intake.status === "CONFIRM" || intake.status === "ASKING") && intake.expiresAt.getTime() > Date.now();
  if (!open) {
    if (isDeleteReply(body)) {
      await botReply(client, "Ye entry pehle hi band ho chuki thi, kuch save nahi hua.", false);
      return true;
    }
    return false;
  }
  const newer = await prisma.intake.findFirst({
    where: { clientId: client.id, status: { in: ["CONFIRM", "ASKING"] }, expiresAt: { gt: new Date() }, createdAt: { gt: intake.createdAt } },
    select: { id: true },
  });
  if (newer) {
    await botReply(client, "Ye sawal purana ho gaya hai, iske baad ek aur entry shuru hui thi. Taaza sawal pe reply kijiye, ya message seedha likhiye.", false);
    return true;
  }
  if (isDeleteReply(body)) {
    await prisma.intake.update({ where: { id: intake.id }, data: { status: "CANCELLED" } });
    await botReply(client, "Theek hai, ye entry hata di. Kuch save nahi hua.", false);
    return true;
  }
  // The answer goes to the normal flow, which applies it to this waiting entry.
  await handleCustomerText(client.workspaceId, client.id, body);
  return true;
}

/** The entry saved when an intake was posted (within a few seconds after). */
async function savedFromIntake(clientId: string, postedAt: Date): Promise<{ kind: "money" | "voucher"; id: string } | null> {
  const from = new Date(postedAt.getTime() - 5000);
  const to = new Date(postedAt.getTime() + 15000);
  const [moneyRow, voucher] = await Promise.all([
    prisma.moneyEntry.findFirst({ where: { clientId, createdAt: { gte: from, lte: to } }, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true } }),
    prisma.voucherDraft.findFirst({ where: { clientId, createdAt: { gte: from, lte: to } }, orderBy: { createdAt: "asc" }, select: { id: true, createdAt: true } }),
  ]);
  if (moneyRow && (!voucher || moneyRow.createdAt <= voucher.createdAt)) return { kind: "money", id: moneyRow.id };
  if (voucher) return { kind: "voucher", id: voucher.id };
  return null;
}

async function quotedMoney(client: Client, entryId: string, body: string, viaSummary = false): Promise<boolean> {
  const entry = await prisma.moneyEntry.findFirst({ where: { id: entryId, clientId: client.id } });
  if (!entry) {
    await botReply(client, "Ye entry ab books me nahi hai (pehle hi hat gayi).", false);
    return true;
  }
  const row = {
    id: entry.id,
    type: entry.type as MoneyType,
    amount: Number(entry.amount),
    category: entry.category,
    date: entry.entryDate,
    mode: normalizeMode(entry.mode),
    party: entry.party,
    notes: entry.notes,
  };
  if (isDeleteReply(body)) {
    await prisma.moneyEntry.delete({ where: { id: entry.id } });
    if (entry.attachmentId) await prisma.moneyAttachment.deleteMany({ where: { id: entry.attachmentId } });
    await botReply(client, "🗑️ Ye entry hata di: " + rowText(row));
    return true;
  }
  const custom = await prisma.moneyCategory.findMany({ where: { clientId: client.id }, select: { type: true, name: true } });
  const known = [...allCategories("INCOME", custom as { type: MoneyType; name: string }[]), ...allCategories("EXPENSE", custom as { type: MoneyType; name: string }[])];
  const direct = amountChange(body);
  const changes = direct ? { amount: direct } : readEdits(body, new Date(), known);
  // Only change what the reply clearly asks for. A category the reply did not name stays as it is.
  if (!changes.category && /^\s*(category|cat|head)\b/i.test(body) === false) delete changes.category;
  if (Object.keys(changes).length) {
    const draft: MoneyDraft = { type: row.type, amount: row.amount, category: row.category, date: row.date, mode: row.mode, party: row.party, notes: row.notes };
    const next = applyEdits(draft, changes, custom as { type: MoneyType; name: string }[]);
    await prisma.moneyEntry.update({
      where: { id: entry.id },
      data: { type: next.type, amount: next.amount, category: next.category, entryDate: next.date, mode: normalizeMode(next.mode), party: next.party, notes: next.notes },
    });
    await botReply(client, "✏️ Ye entry badal di: " + rowText({ ...row, ...next }));
    return true;
  }
  if (viaSummary) return false;
  if (/^\s*(haan|han|ha|yes|ok|okay|theek hai|thik hai|sahi hai)\s*[.!]*\s*$/i.test(body)) {
    await botReply(client, "Ye entry pehle se save hai: " + rowText(row), false);
    return true;
  }
  // Something else, like a new entry: handle it normally.
  if (/\d/.test(body) && /[a-z]{3,}/i.test(body)) return false;
  await botReply(client, "Ye reply samajh nahi aaya, entry waisi hi hai: " + rowText(row) + "\n" + EDIT_HELP, false);
  return true;
}

async function quotedVoucher(client: Client, voucherId: string, body: string, viaSummary = false): Promise<boolean> {
  const voucher = await prisma.voucherDraft.findFirst({ where: { id: voucherId, clientId: client.id } });
  if (!voucher) {
    await botReply(client, "Ye entry ab books me nahi hai (pehle hi hat gayi).", false);
    return true;
  }
  const label = { SALES: "Sale", PURCHASE: "Purchase", PAYMENT: "Payment", RECEIPT: "Receipt", CONTRA: "Contra" }[voucher.kind] ?? voucher.kind;
  const line = label + " " + voucher.voucherNumber + ": " + voucher.partyLedger + ", " + money(voucher.amount) + ", " + dmy(voucher.voucherDate);
  if (isDeleteReply(body)) {
    if (voucher.status === "PUSHED") {
      await botReply(client, line + "\nYe entry Tally me ja chuki hai, isliye yahan se nahi hata sakta. Pehle Tally me undo kijiye.", false);
      return true;
    }
    const jobs = await prisma.tallyJob.findMany({
      where: { workspaceId: client.workspaceId, clientId: client.id, type: "PUSH_VOUCHERS", status: { in: ["QUEUED", "CLAIMED", "FAILED"] } },
    });
    const withVoucher = jobs.filter((job) => jobVoucherIds(job.payload).includes(voucher.id));
    if (withVoucher.some((job) => job.status === "CLAIMED")) {
      await botReply(client, "Tally connector ye entry abhi bhej raha hai. Ek minute baad dobara try kijiye.", false);
      return true;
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
      data: { workspaceId: client.workspaceId, clientId: client.id, status: "DELETED", message: "Voucher " + voucher.voucherNumber + " deleted from WhatsApp; its stock entries were reversed." },
    });
    await botReply(client, "🗑️ Ye entry hata di: " + line);
    return true;
  }
  const amount = amountChange(body);
  if (amount) {
    if (voucher.status === "PUSHED") {
      await botReply(client, line + "\nYe entry Tally me ja chuki hai, isliye yahan se nahi badal sakta.", false);
      return true;
    }
    const tax = Number(voucher.cgst || 0) + Number(voucher.sgst || 0) + Number(voucher.igst || 0);
    if (tax > 0) {
      await botReply(client, line + "\nGST wali entry ka amount yahan se nahi badalta. *delete* karke sahi entry dobara bhej dijiye.", false);
      return true;
    }
    const value = amount.toFixed(2);
    await prisma.voucherDraft.update({ where: { id: voucher.id }, data: { amount: value, taxable: value } });
    await prisma.voucherLine.updateMany({ where: { voucherId: voucher.id }, data: { amount: value } });
    await botReply(client, "✏️ Ye entry badal di: " + label + " " + voucher.voucherNumber + ": " + voucher.partyLedger + ", " + money(value) + ", " + dmy(voucher.voucherDate));
    return true;
  }
  if (viaSummary) return false;
  if (/\d/.test(body) && /[a-z]{3,}/i.test(body)) return false;
  await botReply(client, "Ye reply samajh nahi aaya, entry waisi hi hai: " + line + "\n" + EDIT_HELP, false);
  return true;
}

function jobVoucherIds(payload: unknown): string[] {
  const vouchers = payload && typeof payload === "object" ? (payload as { vouchers?: unknown }).vouchers : null;
  if (!Array.isArray(vouchers)) return [];
  return vouchers.map((item) => (item && typeof item === "object" ? (item as { id?: unknown }).id : null)).filter((id): id is string => typeof id === "string");
}

async function currentOf(itemId: string): Promise<number> {
  const [item, sum] = await Promise.all([
    prisma.stockItem.findUnique({ where: { id: itemId }, select: { openingStock: true } }),
    prisma.stockMovement.aggregate({ where: { itemId }, _sum: { qty: true } }),
  ]);
  return Math.round((Number(item?.openingStock ?? 0) + Number(sum._sum.qty ?? 0)) * 1000) / 1000;
}

async function quotedStockMove(client: Client, moveId: string, body: string): Promise<boolean> {
  const move = await prisma.stockMovement.findFirst({ where: { id: moveId, clientId: client.id }, include: { item: true } });
  if (!move) {
    await botReply(client, "Ye stock entry ab nahi hai (pehle hi hat gayi).", false);
    return true;
  }
  if (isDeleteReply(body)) {
    if (move.voucherId) {
      await botReply(client, "Ye stock entry bill se aayi hai. Bill wale message pe reply karke delete kijiye.", false);
      return true;
    }
    await prisma.stockMovement.delete({ where: { id: move.id } });
    await botReply(client, "🗑️ Ye stock entry hata di: " + move.item.name + ". Ab stock: " + (await currentOf(move.itemId)) + " " + move.item.unit);
    return true;
  }
  if (/\d/.test(body) && /[a-z]{3,}/i.test(body)) return false;
  await botReply(client, "Ye stock entry: " + move.item.name + ". Hatane ke liye is message pe reply karke *delete* likhiye.", false);
  return true;
}

async function quotedStockItem(client: Client, itemId: string, body: string): Promise<boolean> {
  const item = await prisma.stockItem.findFirst({ where: { id: itemId, clientId: client.id } });
  if (!item) {
    await botReply(client, "Ye item ab stock me nahi hai (pehle hi hat gaya).", false);
    return true;
  }
  if (isDeleteReply(body)) {
    const invoiceMoves = await prisma.stockMovement.count({ where: { itemId: item.id, voucherId: { not: null } } });
    if (invoiceMoves) {
      await botReply(client, item.name + " ke bills me entries hain, isliye nahi hataya. Web par Stock page se hata sakte hain.", false);
      return true;
    }
    await prisma.stockItem.delete({ where: { id: item.id } });
    await botReply(client, "🗑️ Item hata diya: " + item.name);
    return true;
  }
  if (/\d/.test(body) && /[a-z]{3,}/i.test(body)) return false;
  await botReply(client, "Ye item: " + item.name + ". Hatane ke liye is message pe reply karke *delete* likhiye.", false);
  return true;
}
