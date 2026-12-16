import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import { prisma } from "@/lib/db";

/**
 * Links each bot message to what it was about, so a customer who replies to (quotes) that
 * bot message can change or delete exactly that entry, or answer exactly that question.
 */

export type RefKind = "intake" | "money" | "voucher" | "stockItem" | "stockMove";
export type MessageRef = { kind: RefKind; id: string };

type Turn = { since: Date };

const turns = new AsyncLocalStorage<Turn>();

/** Runs one incoming message, remembering when it started. */
export async function runMessageTurn<T>(work: () => Promise<T>): Promise<T> {
  return turns.run({ since: new Date() }, work);
}

const SAVED = /✅|🗑|✏|save ho gaya|hata di|hata diya|badal di|badal diya/i;

async function openIntake(clientId: string): Promise<MessageRef | null> {
  const open = await prisma.intake.findFirst({
    where: { clientId, status: { in: ["CONFIRM", "ASKING"] }, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return open ? { kind: "intake", id: open.id } : null;
}

/** The newest entry saved or changed since this message arrived. */
async function savedInTurn(clientId: string, since: Date, text: string): Promise<MessageRef | null> {
  // "🗑️ Pichli entry hata di" is about an entry that no longer exists.
  if (/hata di|hata diya/i.test(text) && !/save ho gaya/i.test(text)) return null;
  const [money, voucher, item, move] = await Promise.all([
    prisma.moneyEntry.findFirst({ where: { clientId, updatedAt: { gte: since } }, orderBy: { updatedAt: "desc" }, select: { id: true, updatedAt: true } }),
    prisma.voucherDraft.findFirst({ where: { clientId, updatedAt: { gte: since } }, orderBy: { updatedAt: "desc" }, select: { id: true, updatedAt: true } }),
    prisma.stockItem.findFirst({ where: { clientId, updatedAt: { gte: since } }, orderBy: { updatedAt: "desc" }, select: { id: true, updatedAt: true } }),
    prisma.stockMovement.findFirst({ where: { clientId, createdAt: { gte: since }, voucherId: null }, orderBy: { createdAt: "desc" }, select: { id: true, createdAt: true } }),
  ]);
  const found: { ref: MessageRef; at: Date }[] = [];
  if (money) found.push({ ref: { kind: "money", id: money.id }, at: money.updatedAt });
  if (voucher) found.push({ ref: { kind: "voucher", id: voucher.id }, at: voucher.updatedAt });
  if (move) found.push({ ref: { kind: "stockMove", id: move.id }, at: move.createdAt });
  // A new item comes with its opening movement; the item is what the confirmation is about.
  else if (item) found.push({ ref: { kind: "stockItem", id: item.id }, at: item.updatedAt });
  if (!found.length) return null;
  if (/item/i.test(text) && item) return { kind: "stockItem", id: item.id };
  found.sort((a, b) => b.at.getTime() - a.at.getTime());
  return found[0]!.ref;
}

/**
 * What a bot reply is about: the record saved in this turn when the reply confirms a save,
 * otherwise the entry draft that is waiting for the customer's answer.
 */
export async function refForBotReply(client: { id: string }, text: string): Promise<MessageRef | null> {
  const turn = turns.getStore();
  if (SAVED.test(text)) {
    const saved = await savedInTurn(client.id, turn?.since ?? new Date(Date.now() - 60_000), text);
    if (saved) return saved;
  }
  return openIntake(client.id);
}
