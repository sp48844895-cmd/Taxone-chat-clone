import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { creditSummary, grantCredits, setCreditEnforcement } from "@/server/credits";
import { handle, jsonError, requireAdmin, requireSuperAdmin } from "@/server/http";

/** Credit balance and recent grants. An admin sees their own business; the platform admin may name any. */
export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAdmin();
    if (!auth.ok) return auth.response;
    const asked = new URL(request.url).searchParams.get("workspaceId");
    const workspaceId = asked && auth.ctx.role === "SUPER_ADMIN" ? asked : auth.ctx.workspace.id;
    return NextResponse.json(await creditSummary(workspaceId));
  });
}

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("grant"), workspaceId: z.string().min(1), credits: z.number().int(), note: z.string().trim().max(200).optional().default("") }),
  z.object({ action: z.literal("enforce"), workspaceId: z.string().min(1), enforce: z.boolean() }),
]);

/** Granting credits and switching enforcement on or off is for the platform admin only. */
export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireSuperAdmin();
    if (!auth.ok) return auth.response;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    if (parsed.data.action === "grant") {
      await grantCredits(parsed.data.workspaceId, parsed.data.credits, parsed.data.note, auth.ctx.user.name);
    } else {
      await setCreditEnforcement(parsed.data.workspaceId, parsed.data.enforce);
    }
    return NextResponse.json(await creditSummary(parsed.data.workspaceId));
  });
}
