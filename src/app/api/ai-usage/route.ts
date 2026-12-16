import { NextResponse } from "next/server";

import { handle, jsonError, requireAuth } from "@/server/http";
import { aiUsageSummary, parseRange } from "@/server/ai-usage";

/** AI usage and cost. Admins see their own workspace; the platform admin sees every workspace. */
export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    if (auth.ctx.role !== "ADMIN" && auth.ctx.role !== "SUPER_ADMIN") return jsonError("Only an admin can see AI usage.", 403);
    const workspaceId = auth.ctx.role === "SUPER_ADMIN" ? null : auth.ctx.workspace.id;
    return NextResponse.json(await aiUsageSummary(workspaceId, new Date(), parseRange(new URL(request.url).searchParams.get("range"))));
  });
}
