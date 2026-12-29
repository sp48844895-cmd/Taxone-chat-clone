import "server-only";

import type { Prisma, WriteIntent } from "@prisma/client";

import { prisma } from "@/lib/db";
import { toPaise } from "@/lib/accounting/engine";
import { DEFAULT_POLICY, evaluateGuards, needsApproval, type GuardEntry, type GuardHit, type GuardPolicy } from "@/lib/intents/guards";
import { can, type Actor } from "@/lib/permissions";
import { normalizePhone } from "@/lib/phone";
import { botReplyWithButtons, outsideCollection, sendBotText } from "@/server/bot-reply";
import { ChatError } from "@/server/errors";

/** How long an entry waits for an approver before it lapses. */
const PENDING_DAYS = 7;

export async function loadPolicy(clientId: string): Promise<GuardPolicy> {
  const row = await prisma.approvalPolicy.findUnique({ where: { clientId } });
  if (!row) return DEFAULT_POLICY;
  return {
    staffLimitPaise: Number(row.staffLimitPaise),
    duplicateGuard: row.duplicateGuard,
    duplicateWindowDays: row.duplicateWindowDays,
    expensePartyGuard: row.expensePartyGuard,
  };
}

export async function savePolicy(clientId: string, policy: GuardPolicy): Promise<GuardPolicy> {
  const data = {
    staffLimitPaise: BigInt(Math.max(0, Math.round(policy.staffLimitPaise))),
    duplicateGuard: policy.duplicateGuard,
    duplicateWindowDays: Math.min(60, Math.max(0, Math.round(policy.duplicateWindowDays))),
    expensePartyGuard: policy.expensePartyGuard,
  };
  await prisma.approvalPolicy.upsert({ where: { clientId }, create: { clientId, ...data }, update: data });
  return loadPolicy(clientId);
}

/** Runs the money guards for an entry about to be saved (the dry run). */
export async function dryRunGuards(clientId: string, entry: GuardEntry): Promise<{ policy: GuardPolicy; hits: GuardHit[] }> {
  const policy = await loadPolicy(clientId);
  const since = new Date(Date.parse(entry.date + "T00:00:00Z") - (policy.duplicateWindowDays + 1) * 86_400_000);
  const sinceDate = Number.isFinite(since.getTime()) ? since.toISOString().slice(0, 10) : "";
  const [recent, parties] = await Promise.all([
    prisma.voucherDraft.findMany({
      where: {
        clientId,
        status: { not: "CANCELLED" },
        reversesId: null,
        partyLedger: { equals: entry.party, mode: "insensitive" },
        OR: [{ voucherDate: { gte: sinceDate } }, ...(entry.invoiceNo ? [{ voucherNumber: entry.invoiceNo }] : [])],
      },
      select: { kind: true, partyLedger: true, amount: true, voucherDate: true, voucherNumber: true },
      take: 50,
    }),
    policy.expensePartyGuard && entry.kind === "EXPENSE" ? prisma.party.findMany({ where: { clientId }, select: { name: true } }) : Promise.resolve([]),
  ]);
  const hits = evaluateGuards({
    entry,
    policy,
    recent: recent.map((row) => ({
      kind: entry.kind === "EXPENSE" && row.kind === "PAYMENT" ? "EXPENSE" : entry.kind === "INCOME" && row.kind === "RECEIPT" ? "INCOME" : row.kind,
      party: row.partyLedger,
      amountPaise: toPaise(row.amount),
      date: row.voucherDate,
      number: row.voucherNumber,
    })),
    partyNames: parties.map((party) => party.name),
  });
  return { policy, hits };
}

export type HoldInput = {
  workspaceId: string;
  clientId: string;
  idempotencyKey: string;
  action: string;
  summary: string;
  entry: GuardEntry;
  payload: Prisma.InputJsonValue;
  hits: GuardHit[];
  intakeId?: string;
  waMessageId?: string | null;
  requestedBy: { phone?: string; userId?: string; name: string; role: string };
};

async function logEvent(db: Prisma.TransactionClient | typeof prisma, intentId: string, event: string, actor: string, detail = "") {
  await db.intentEvent.create({ data: { intentId, event, actor, detail: detail.slice(0, 500) } });
}

/**
 * Parks an entry for approval. The idempotency key makes a repeated request
 * (a second "yes", a redelivered webhook) return the same intent instead of
 * creating another.
 */
export async function holdForApproval(input: HoldInput): Promise<{ intent: WriteIntent; created: boolean }> {
  const existing = await prisma.writeIntent.findUnique({ where: { workspaceId_idempotencyKey: { workspaceId: input.workspaceId, idempotencyKey: input.idempotencyKey } } });
  if (existing) return { intent: existing, created: false };
  try {
    const intent = await prisma.$transaction(async (tx) => {
      const created = await tx.writeIntent.create({
        data: {
          workspaceId: input.workspaceId,
          clientId: input.clientId,
          idempotencyKey: input.idempotencyKey,
          action: input.action,
          summary: input.summary.slice(0, 1000),
          party: input.entry.party,
          amountPaise: BigInt(input.entry.amountPaise),
          voucherDate: input.entry.date,
          payload: input.payload,
          guards: input.hits as unknown as Prisma.InputJsonValue,
          intakeId: input.intakeId,
          waMessageId: input.waMessageId ?? null,
          requestedByPhone: input.requestedBy.phone ?? "",
          requestedByUserId: input.requestedBy.userId,
          requestedByName: input.requestedBy.name,
          requestedByRole: input.requestedBy.role,
          expiresAt: new Date(Date.now() + PENDING_DAYS * 86_400_000),
        },
      });
      await logEvent(tx, created.id, "REQUESTED", input.requestedBy.name || input.requestedBy.phone || "", input.hits.map((hit) => hit.message).join(" "));
      return created;
    });
    return { intent, created: true };
  } catch (error) {
    // Lost a race with the same request: hand back the one that won.
    const winner = await prisma.writeIntent.findUnique({ where: { workspaceId_idempotencyKey: { workspaceId: input.workspaceId, idempotencyKey: input.idempotencyKey } } });
    if (winner) return { intent: winner, created: false };
    throw error;
  }
}

export function approvalCard(intent: Pick<WriteIntent, "seq" | "summary" | "requestedByName" | "requestedByPhone" | "guards">): string {
  const hits = Array.isArray(intent.guards) ? (intent.guards as unknown as GuardHit[]) : [];
  return [
    "🔔 Approval chahiye #" + intent.seq,
    "From: " + (intent.requestedByName || intent.requestedByPhone || "Team"),
    "",
    intent.summary,
    "",
    ...hits.map((hit) => "⚠️ " + hit.message),
    "",
    "Reply: approve " + intent.seq + "  ya  reject " + intent.seq + " <reason>",
  ].join("\n");
}

/** WhatsApp numbers in this workspace allowed to approve, each with the chat to message them in. */
export async function whatsappApprovers(workspaceId: string, exceptPhone?: string) {
  const [workspace, members] = await Promise.all([
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { customerPhone: true } }),
    prisma.whatsAppMember.findMany({ where: { workspaceId, role: { in: ["OWNER", "ACCOUNTANT"] } }, select: { phone: true } }),
  ]);
  const phones = new Set<string>();
  if (workspace?.customerPhone) phones.add(normalizePhone(workspace.customerPhone) ?? workspace.customerPhone);
  for (const member of members) phones.add(member.phone);
  if (exceptPhone) phones.delete(normalizePhone(exceptPhone) ?? exceptPhone);
  if (phones.size === 0) return [];
  return prisma.client.findMany({ where: { workspaceId, phone: { in: [...phones] } }, select: { id: true, workspaceId: true, phone: true } });
}

/** Tells the approvers on WhatsApp. Returns how many were messaged. */
export async function notifyApprovers(intent: WriteIntent): Promise<number> {
  const approvers = await whatsappApprovers(intent.workspaceId, intent.requestedByPhone);
  const text = approvalCard(intent);
  await outsideCollection(async () => {
    for (const approver of approvers) {
      await botReplyWithButtons(approver, text, [
        { id: "intent:approve:" + intent.seq, title: "Approve" },
        { id: "intent:reject:" + intent.seq, title: "Reject" },
      ]);
    }
  });
  if (approvers.length) await logEvent(prisma, intent.id, "NOTIFIED", "", approvers.length + " approver(s) on WhatsApp");
  return approvers.length;
}

export type Decider = { actor: Actor; phone?: string; userId?: string; name: string };

/** What applying an approved intent must do: write the entry, and say which voucher it became. */
export type Applier = (intent: WriteIntent) => Promise<{ voucherId: string | null }>;

export type DecisionResult =
  | { ok: true; intent: WriteIntent }
  | { ok: false; reason: "not_found" | "not_allowed" | "own_request" | "already_decided" | "apply_failed"; intent?: WriteIntent; message: string };

/**
 * Approves or rejects a pending intent.
 *
 * The move out of PENDING is a single conditional update, so two approvers
 * tapping at the same moment cannot both win, and an intent can never be
 * applied twice. Nobody approves their own entry.
 */
export async function decideIntent(input: {
  workspaceId: string;
  seq?: number;
  id?: string;
  decision: "approve" | "reject";
  note?: string;
  by: Decider;
  apply: Applier;
  /** Limits the decision to clients this person may see (web staff). */
  clientIds?: string[];
}): Promise<DecisionResult> {
  if (!can(input.by.actor, "entry.approve")) {
    return { ok: false, reason: "not_allowed", message: "Approve ya reject sirf Owner ya Accountant kar sakte hain." };
  }
  const intent = await prisma.writeIntent.findFirst({
    where: { workspaceId: input.workspaceId, ...(input.id ? { id: input.id } : { seq: input.seq ?? -1 }), ...(input.clientIds ? { clientId: { in: input.clientIds } } : {}) },
  });
  if (!intent) return { ok: false, reason: "not_found", message: "Is number ka koi approval request nahi mila." };
  const byPhone = input.by.phone ? normalizePhone(input.by.phone) ?? input.by.phone : "";
  if ((byPhone && byPhone === intent.requestedByPhone) || (input.by.userId && input.by.userId === intent.requestedByUserId)) {
    return { ok: false, reason: "own_request", intent, message: "Apni hi entry khud approve nahi kar sakte." };
  }
  const now = new Date();
  if (intent.status === "PENDING" && intent.expiresAt && intent.expiresAt < now) {
    await prisma.writeIntent.updateMany({ where: { id: intent.id, status: "PENDING" }, data: { status: "EXPIRED" } });
    return { ok: false, reason: "already_decided", intent, message: "#" + intent.seq + " expire ho chuka hai. Entry dobara bhejni hogi." };
  }
  const next = input.decision === "approve" ? "APPROVED" : "REJECTED";
  const claimed = await prisma.writeIntent.updateMany({
    where: { id: intent.id, status: "PENDING" },
    data: { status: next, decidedByPhone: byPhone, decidedByUserId: input.by.userId, decidedByName: input.by.name, decidedAt: now, decisionNote: (input.note ?? "").slice(0, 200) },
  });
  if (claimed.count === 0) {
    const current = await prisma.writeIntent.findUnique({ where: { id: intent.id } });
    return { ok: false, reason: "already_decided", intent: current ?? intent, message: "#" + intent.seq + " par pehle hi faisla ho chuka hai (" + (current?.status ?? intent.status).toLowerCase() + ")." };
  }
  await logEvent(prisma, intent.id, next, input.by.name, input.note ?? "");
  if (next === "REJECTED") {
    if (intent.intakeId) await prisma.intake.updateMany({ where: { id: intent.intakeId, status: "REVIEW" }, data: { status: "CANCELLED" } });
    return { ok: true, intent: (await prisma.writeIntent.findUnique({ where: { id: intent.id } }))! };
  }
  return applyApproved(intent.id, input.apply);
}

/** Writes an APPROVED intent to the books. Also used to retry one that FAILED. */
export async function applyApproved(intentId: string, apply: Applier): Promise<DecisionResult> {
  const approved = await prisma.writeIntent.findUnique({ where: { id: intentId } });
  if (!approved || approved.status !== "APPROVED") {
    return { ok: false, reason: "already_decided", intent: approved ?? undefined, message: "Ye entry apply hone ki state me nahi hai." };
  }
  try {
    const { voucherId } = await apply(approved);
    const done = await prisma.writeIntent.update({ where: { id: intentId }, data: { status: "APPLIED", voucherId, error: "" } });
    await logEvent(prisma, intentId, "APPLIED", "", voucherId ?? "");
    return { ok: true, intent: done };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Entry could not be saved.";
    const failed = await prisma.writeIntent.update({ where: { id: intentId }, data: { status: "FAILED", error: message.slice(0, 500) } });
    await logEvent(prisma, intentId, "FAILED", "", message);
    return { ok: false, reason: "apply_failed", intent: failed, message: "Approve ho gaya, par entry save nahi ho payi: " + message };
  }
}

/** Puts a FAILED intent back to APPROVED and applies it again. */
export async function retryIntent(workspaceId: string, id: string, apply: Applier): Promise<DecisionResult> {
  const moved = await prisma.writeIntent.updateMany({ where: { id, workspaceId, status: "FAILED" }, data: { status: "APPROVED" } });
  if (moved.count === 0) throw new ChatError("Only a failed entry can be retried.", 400);
  await logEvent(prisma, id, "RETRY", "");
  return applyApproved(id, apply);
}

export async function listIntents(workspaceId: string, options: { clientIds?: string[]; status?: "pending" | "history"; take?: number } = {}) {
  const pending = options.status !== "history";
  const rows = await prisma.writeIntent.findMany({
    where: {
      workspaceId,
      ...(options.clientIds ? { clientId: { in: options.clientIds } } : {}),
      status: pending ? { in: ["PENDING", "FAILED"] } : { notIn: ["PENDING"] },
    },
    orderBy: { createdAt: "desc" },
    take: options.take ?? 100,
    include: { client: { select: { name: true } }, events: { orderBy: { createdAt: "asc" } } },
  });
  return rows.map((row) => ({
    id: row.id,
    seq: row.seq,
    status: row.status,
    clientId: row.clientId,
    clientName: row.client.name,
    action: row.action,
    summary: row.summary,
    party: row.party,
    amount: (Number(row.amountPaise) / 100).toFixed(2),
    voucherDate: row.voucherDate,
    guards: (Array.isArray(row.guards) ? row.guards : []) as unknown as GuardHit[],
    requestedBy: row.requestedByName || row.requestedByPhone,
    requestedByRole: row.requestedByRole,
    decidedBy: row.decidedByName || row.decidedByPhone,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    decisionNote: row.decisionNote,
    voucherId: row.voucherId,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    events: row.events.map((event) => ({ event: event.event, actor: event.actor, detail: event.detail, at: event.createdAt.toISOString() })),
  }));
}

/** Tells the person who asked what was decided, in their own chat. */
export async function tellRequester(intent: WriteIntent, text: string): Promise<void> {
  if (!intent.requestedByPhone) return;
  const chat = await prisma.client.findUnique({ where: { workspaceId_phone: { workspaceId: intent.workspaceId, phone: intent.requestedByPhone } }, select: { id: true, workspaceId: true, phone: true } });
  if (chat) await outsideCollection(() => sendBotText(chat, text));
}

export { needsApproval };
