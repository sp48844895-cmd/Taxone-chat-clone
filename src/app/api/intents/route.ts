import { NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { fieldError } from "@/lib/validators";
import { clientScope, viewerFrom } from "@/server/access";
import type { AuthContext } from "@/server/auth";
import { applyEntryIntent } from "@/server/customer-flow";
import { handle, jsonError, requireStaff } from "@/server/http";
import { decideIntent, listIntents, loadPolicy, retryIntent, savePolicy, tellRequester } from "@/server/intents";

async function visibleClientIds(ctx: AuthContext): Promise<string[]> {
  const rows = await prisma.client.findMany({ where: clientScope(ctx.workspace.id, viewerFrom(ctx)), select: { id: true } });
  return rows.map((row) => row.id);
}

/** The approvals inbox: entries waiting for a decision, or the history of decided ones. */
export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const url = new URL(request.url);
    const clientIds = await visibleClientIds(auth.ctx);
    const policyFor = url.searchParams.get("policy");
    if (policyFor) {
      if (!clientIds.includes(policyFor)) return jsonError("Client not found.", 404);
      const policy = await loadPolicy(policyFor);
      return NextResponse.json({ policy: { ...policy, staffLimit: policy.staffLimitPaise / 100 } });
    }
    const status = url.searchParams.get("status") === "history" ? "history" : "pending";
    return NextResponse.json({
      intents: await listIntents(auth.ctx.workspace.id, { clientIds, status }),
      canApprove: can({ via: "web", role: auth.ctx.role }, "entry.approve"),
    });
  });
}

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["approve", "reject"]), id: z.string().min(1), note: z.string().trim().max(200).optional().default("") }),
  z.object({ action: z.literal("retry"), id: z.string().min(1) }),
  z.object({
    action: z.literal("policy"),
    clientId: z.string().min(1),
    staffLimit: z.number().min(0).max(1e10),
    duplicateGuard: z.boolean(),
    duplicateWindowDays: z.number().int().min(0).max(60),
    expensePartyGuard: z.boolean(),
  }),
]);

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    const actor = { via: "web" as const, role: auth.ctx.role };
    const clientIds = await visibleClientIds(auth.ctx);
    const data = parsed.data;

    if (data.action === "policy") {
      if (!can(actor, "settings.guards")) return jsonError("Only an admin can change approval limits.", 403);
      if (!clientIds.includes(data.clientId)) return jsonError("Client not found.", 404);
      const policy = await savePolicy(data.clientId, {
        staffLimitPaise: Math.round(data.staffLimit * 100),
        duplicateGuard: data.duplicateGuard,
        duplicateWindowDays: data.duplicateWindowDays,
        expensePartyGuard: data.expensePartyGuard,
      });
      return NextResponse.json({ policy: { ...policy, staffLimit: policy.staffLimitPaise / 100 } });
    }
    if (!can(actor, "entry.approve")) return jsonError("You cannot approve entries.", 403);

    if (data.action === "retry") {
      const owned = await prisma.writeIntent.findFirst({ where: { id: data.id, workspaceId: auth.ctx.workspace.id, clientId: { in: clientIds } }, select: { id: true } });
      if (!owned) return jsonError("Entry not found.", 404);
      const result = await retryIntent(auth.ctx.workspace.id, data.id, applyEntryIntent);
      return result.ok ? NextResponse.json({ ok: true, status: result.intent.status }) : jsonError(result.message, 409);
    }

    const result = await decideIntent({
      workspaceId: auth.ctx.workspace.id,
      id: data.id,
      decision: data.action,
      note: data.note,
      by: { actor, userId: auth.ctx.user.id, name: auth.ctx.user.name },
      apply: applyEntryIntent,
      clientIds,
    });
    if (!result.ok) {
      const status = result.reason === "not_found" ? 404 : result.reason === "not_allowed" || result.reason === "own_request" ? 403 : 409;
      return jsonError(result.message, status);
    }
    const intent = result.intent;
    await tellRequester(
      intent,
      intent.status === "REJECTED"
        ? "❌ Aapki entry #" + intent.seq + " (" + intent.action + " · " + (intent.party || "—") + ") reject hui" + (intent.decisionNote ? ": " + intent.decisionNote : ".") + " Kuch save nahi hua."
        : "✅ Aapki entry #" + intent.seq + " " + auth.ctx.user.name + " ne approve kar di.",
    );
    return NextResponse.json({ ok: true, status: intent.status, voucherId: intent.voucherId });
  });
}
