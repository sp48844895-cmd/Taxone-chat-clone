import "server-only";

import { randomInt } from "node:crypto";

import { prisma } from "@/lib/db";
import { normalizePhone } from "@/lib/phone";
import { sendBotText } from "@/server/bot-reply";
import { ensureMemberThread } from "@/server/conversation";
import { upsertWhatsAppRole, type WhatsAppRoleValue } from "@/server/rbac";

const CODE_HOURS = 24;
const MAX_TRIES = 5;
const TRY_WINDOW_MS = 60 * 60 * 1000;

/** Wrong codes tried per phone, so a number cannot sit guessing. Lives in this process. */
const tries = new Map<string, { count: number; since: number }>();

function tooManyTries(phone: string): boolean {
  const now = Date.now();
  const row = tries.get(phone);
  if (!row || now - row.since > TRY_WINDOW_MS) return false;
  return row.count >= MAX_TRIES;
}

function noteWrongTry(phone: string): void {
  const now = Date.now();
  const row = tries.get(phone);
  if (!row || now - row.since > TRY_WINDOW_MS) tries.set(phone, { count: 1, since: now });
  else row.count += 1;
}

/** Creates a one-time, 24-hour code that lets one WhatsApp number join this company with the given role. */
export async function createLinkCode(workspaceId: string, role: Exclude<WhatsAppRoleValue, "OWNER">, createdBy: string): Promise<string> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = String(randomInt(10_000_000, 100_000_000));
    const clash = await prisma.linkCode.findUnique({ where: { code } });
    if (clash) continue;
    await prisma.linkCode.create({ data: { workspaceId, code, role, createdBy, expiresAt: new Date(Date.now() + CODE_HOURS * 60 * 60 * 1000) } });
    return code;
  }
  throw new Error("Could not create a join code. Try again.");
}

export type JoinResult =
  | { ok: true; workspaceId: string; threadId: string; role: WhatsAppRoleValue; company: string }
  | { ok: false; reason: "invalid" | "locked" | "already_owner" };

/**
 * Redeems a join code for a phone number: the number becomes a team member
 * of the company and gets a thread that writes to the company's books.
 * A code works once. Claiming it is a single conditional update, so two
 * phones sending the same code cannot both get in.
 */
export async function redeemLinkCode(rawPhone: string, code: string, profileName = ""): Promise<JoinResult> {
  const phone = normalizePhone(rawPhone) ?? rawPhone;
  if (tooManyTries(phone)) return { ok: false, reason: "locked" };
  const row = await prisma.linkCode.findUnique({ where: { code }, include: { workspace: { select: { name: true, customerPhone: true } } } });
  if (!row || row.usedAt || row.expiresAt < new Date()) {
    noteWrongTry(phone);
    return { ok: false, reason: "invalid" };
  }
  if (row.workspace.customerPhone && (normalizePhone(row.workspace.customerPhone) ?? row.workspace.customerPhone) === phone) {
    return { ok: false, reason: "already_owner" };
  }
  const claimed = await prisma.linkCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date(), usedByPhone: phone } });
  if (claimed.count === 0) {
    noteWrongTry(phone);
    return { ok: false, reason: "invalid" };
  }
  await upsertWhatsAppRole(row.workspaceId, phone, row.role, profileName);
  const thread = await ensureMemberThread(row.workspaceId, phone, profileName);
  if (!thread) return { ok: false, reason: "invalid" };
  return { ok: true, workspaceId: row.workspaceId, threadId: thread.id, role: row.role, company: row.workspace.name };
}

/** Handles a "join <code>" message from a number. Returns true when the message was a join attempt. */
export async function handleJoinMessage(rawPhone: string, code: string, profileName: string | null): Promise<boolean> {
  const result = await redeemLinkCode(rawPhone, code, profileName ?? "");
  if (!result.ok) {
    // An unknown number has no thread to reply in; say nothing rather than
    // confirm to a stranger whether a code exists.
    return true;
  }
  const thread = await prisma.client.findUnique({ where: { id: result.threadId }, select: { id: true, workspaceId: true, phone: true } });
  if (thread) {
    await sendBotText(
      thread,
      "✅ Aap *" + result.company + "* ki team me jud gaye (" + result.role.toLowerCase() + ").\nAb yahin se entry bhej sakte hain, jaise: _Ramesh se 5000 cash mila_. Kuch bhi bina confirm ke save nahi hoga.",
    );
  }
  return true;
}
