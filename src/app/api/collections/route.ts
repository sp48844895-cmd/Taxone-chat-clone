import { NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { fieldError } from "@/lib/validators";
import { clientScope, viewerFrom } from "@/server/access";
import type { AuthContext } from "@/server/auth";
import { cancelBatch, collectionsOverview, prepareBatch, saveCollectionPolicy, sendBatch, setPartyReminders } from "@/server/collections";
import { handle, jsonError, requireStaff } from "@/server/http";

async function visibleClient(ctx: AuthContext, clientId: string) {
  return prisma.client.findFirst({ where: { id: clientId, ...clientScope(ctx.workspace.id, viewerFrom(ctx)) }, select: { id: true } });
}

/** Receivables by age for one company, with who can be reminded and why not. */
export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const clientId = new URL(request.url).searchParams.get("clientId") ?? "";
    const client = await visibleClient(auth.ctx, clientId);
    if (!client) return jsonError("Client not found.", 404);
    const overview = await collectionsOverview(client.id);
    const pending = await prisma.reminderBatch.findFirst({ where: { clientId: client.id, status: "PENDING" }, include: { reminders: true }, orderBy: { createdAt: "desc" } });
    const recent = await prisma.reminder.findMany({ where: { clientId: client.id, status: { in: ["SENT", "FAILED"] } }, orderBy: { createdAt: "desc" }, take: 30 });
    return NextResponse.json({
      ...overview,
      policy: { ...overview.policy, minAmount: overview.policy.minAmountPaise / 100 },
      canSend: can({ via: "web", role: auth.ctx.role }, "entry.approve"),
      pending: pending ? { id: pending.id, seq: pending.seq, reminders: pending.reminders.map((row) => ({ party: row.partyName, amountPaise: Number(row.amountPaise), daysOverdue: row.daysOverdue })) } : null,
      recent: recent.map((row) => ({ party: row.partyName, amountPaise: Number(row.amountPaise), status: row.status, error: row.error, at: (row.sentAt ?? row.createdAt).toISOString() })),
    });
  });
}

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("allow"), clientId: z.string().min(1), partyId: z.string().min(1), allowed: z.boolean() }),
  z.object({ action: z.literal("prepare"), clientId: z.string().min(1) }),
  z.object({ action: z.enum(["send", "cancel"]), clientId: z.string().min(1), batchId: z.string().min(1) }),
  z.object({
    action: z.literal("policy"),
    clientId: z.string().min(1),
    minDaysOverdue: z.number().int().min(0).max(365),
    minAmount: z.number().min(0).max(1e10),
    cooldownDays: z.number().int().min(1).max(90),
    templateName: z.string().trim().min(1).max(80),
    templateLanguage: z.string().trim().min(2).max(10),
  }),
]);

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    const data = parsed.data;
    const client = await visibleClient(auth.ctx, data.clientId);
    if (!client) return jsonError("Client not found.", 404);
    const actor = { via: "web" as const, role: auth.ctx.role };
    if (!can(actor, "entry.approve")) return jsonError("You cannot manage reminders.", 403);
    if (data.action === "allow") {
      const party = await setPartyReminders(client.id, data.partyId, data.allowed);
      return NextResponse.json({ ok: true, remindersAllowed: party.remindersAllowed });
    }
    if (data.action === "policy") {
      if (!can(actor, "settings.guards")) return jsonError("Only an admin can change reminder settings.", 403);
      const policy = await saveCollectionPolicy(client.id, { minDaysOverdue: data.minDaysOverdue, minAmountPaise: Math.round(data.minAmount * 100), cooldownDays: data.cooldownDays, templateName: data.templateName, templateLanguage: data.templateLanguage });
      return NextResponse.json({ policy });
    }
    if (data.action === "prepare") {
      const batch = await prepareBatch(auth.ctx.workspace.id, client.id, auth.ctx.user.name);
      return NextResponse.json({ batch: { id: batch.id, seq: batch.seq, count: batch.reminders.length, totalPaise: batch.totalPaise, skipped: batch.skipped } });
    }
    if (data.action === "cancel") {
      return NextResponse.json({ ok: await cancelBatch(auth.ctx.workspace.id, { id: data.batchId }, auth.ctx.user.name, [client.id]) });
    }
    return NextResponse.json({ result: await sendBatch(auth.ctx.workspace.id, { id: data.batchId }, auth.ctx.user.name, [client.id]) });
  });
}
