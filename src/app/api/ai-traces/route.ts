import { NextResponse } from "next/server";

import { handle, jsonError, requireAuth } from "@/server/http";
import { getAiTrace, listAiTraces } from "@/server/ai-traces";

/**
 * What was sent to the AI model and what came back, call by call.
 * Admins see their own workspace; the platform admin sees every workspace.
 * `?id=` returns one call in full; without it, a page of recent calls.
 */
export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    if (auth.ctx.role !== "ADMIN" && auth.ctx.role !== "SUPER_ADMIN") return jsonError("Only an admin can see AI traces.", 403);
    const workspaceId = auth.ctx.role === "SUPER_ADMIN" ? null : auth.ctx.workspace.id;
    const params = new URL(request.url).searchParams;
    const id = params.get("id")?.trim();
    if (id) {
      const trace = await getAiTrace(workspaceId, id);
      return trace ? NextResponse.json(trace) : jsonError("That AI call was not found. It may be older than the days traces are kept.", 404);
    }
    return NextResponse.json(
      await listAiTraces(workspaceId, {
        q: params.get("q") ?? undefined,
        feature: params.get("feature") ?? undefined,
        failedOnly: params.get("failed") === "1",
        before: params.get("before") ?? undefined,
        limit: Number(params.get("limit")) || undefined,
      }),
    );
  });
}
