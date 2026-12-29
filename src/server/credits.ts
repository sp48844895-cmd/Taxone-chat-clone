import "server-only";

import { prisma } from "@/lib/db";
import { creditsForCost, creditValueInr, LOW_BALANCE } from "@/lib/credits/meter";
import { ChatError } from "@/server/errors";

/** Records the credits one AI call used and lowers the balance. Never throws: metering must not break a reply. */
export async function meterAiUsage(workspaceId: string | null, costInr: number, feature: string): Promise<void> {
  if (!workspaceId) return;
  const credits = creditsForCost(costInr, creditValueInr());
  if (credits === 0) return;
  try {
    await prisma.$transaction([
      prisma.creditEntry.create({ data: { workspaceId, kind: "USAGE", credits: -credits, note: feature.slice(0, 80) } }),
      prisma.creditAccount.upsert({ where: { workspaceId }, create: { workspaceId, balance: -credits }, update: { balance: { decrement: credits } } }),
    ]);
  } catch (error) {
    console.warn("[credits] could not record usage:", error instanceof Error ? error.message : "unknown");
  }
}

/** Adds (or, with a negative number, removes) credits. Platform admin only; the caller checks that. */
export async function grantCredits(workspaceId: string, credits: number, note: string, createdBy: string) {
  if (!Number.isInteger(credits) || credits === 0 || Math.abs(credits) > 10_000_000) throw new ChatError("Enter a whole number of credits.", 400);
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { id: true } });
  if (!workspace) throw new ChatError("Business not found.", 404);
  const [, account] = await prisma.$transaction([
    prisma.creditEntry.create({ data: { workspaceId, kind: credits > 0 ? "GRANT" : "ADJUST", credits, note: note.slice(0, 200), createdBy } }),
    prisma.creditAccount.upsert({ where: { workspaceId }, create: { workspaceId, balance: credits }, update: { balance: { increment: credits }, lowNotifiedAt: null } }),
  ]);
  return account;
}

export async function setCreditEnforcement(workspaceId: string, enforce: boolean) {
  return prisma.creditAccount.upsert({ where: { workspaceId }, create: { workspaceId, enforce }, update: { enforce } });
}

export type AiGate = { allowed: true; notice: string } | { allowed: false; notice: string };

/**
 * Whether this business may use AI features right now.
 *
 * Usage is always recorded. It only blocks when the platform admin has
 * switched enforcement on for the business and the balance has run out; then
 * the assistant falls back to its rule-based understanding, which costs
 * nothing, and says so once a day. A low balance gets one heads-up.
 */
export async function aiGate(workspaceId: string, now = new Date()): Promise<AiGate> {
  const account = await prisma.creditAccount.findUnique({ where: { workspaceId } });
  if (!account || !account.enforce) return { allowed: true, notice: "" };
  const dueNotice = !account.lowNotifiedAt || now.getTime() - account.lowNotifiedAt.getTime() > 24 * 60 * 60 * 1000;
  if (account.balance <= 0) {
    if (dueNotice) await prisma.creditAccount.update({ where: { workspaceId }, data: { lowNotifiedAt: now } });
    return { allowed: false, notice: dueNotice ? "ℹ️ AI credits khatam ho gaye hain, isliye abhi simple mode chal raha hai. Seedhe likhein, jaise: _Ramesh se 5000 cash mila_. Entries aur reports pehle jaise chalte rahenge." : "" };
  }
  if (account.balance <= LOW_BALANCE && dueNotice) {
    await prisma.creditAccount.update({ where: { workspaceId }, data: { lowNotifiedAt: now } });
    return { allowed: true, notice: "ℹ️ AI credits kam bache hain (" + account.balance + "). Khatam hone par bhi entries aur reports chalte rahenge, bas simple mode me." };
  }
  return { allowed: true, notice: "" };
}

export async function creditSummary(workspaceId: string) {
  const [account, entries] = await Promise.all([
    prisma.creditAccount.findUnique({ where: { workspaceId } }),
    prisma.creditEntry.findMany({ where: { workspaceId, kind: { not: "USAGE" } }, orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const used = await prisma.creditEntry.aggregate({ where: { workspaceId, kind: "USAGE", createdAt: { gte: since } }, _sum: { credits: true } });
  return {
    balance: account?.balance ?? 0,
    enforce: account?.enforce ?? false,
    usedLast30Days: -(used._sum.credits ?? 0),
    creditValueInr: creditValueInr(),
    grants: entries.map((entry) => ({ credits: entry.credits, note: entry.note, by: entry.createdBy, at: entry.createdAt.toISOString() })),
  };
}
