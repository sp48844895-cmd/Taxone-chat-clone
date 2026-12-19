import { NextResponse } from "next/server";

import { exportTrainingDatasetJsonl, getTrainingDatasetStats } from "@/server/ai-training";
import { handle, jsonError, requireAuth } from "@/server/http";

/**
 * Fine-tuning dataset stats & JSONL export.
 * Protected: ADMIN sees their workspace; SUPER_ADMIN sees all workspaces.
 */
export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    if (auth.ctx.role !== "ADMIN" && auth.ctx.role !== "SUPER_ADMIN") {
      return jsonError("Only an admin can export AI training data.", 403);
    }
    const workspaceId = auth.ctx.role === "SUPER_ADMIN" ? null : auth.ctx.workspace.id;
    const params = new URL(request.url).searchParams;
    const format = (params.get("format") ?? "jsonl").toLowerCase();
    const flow = params.get("flow")?.trim() || undefined;

    if (format === "stats") {
      const stats = await getTrainingDatasetStats(workspaceId);
      return NextResponse.json(stats);
    }

    const { jsonl, count } = await exportTrainingDatasetJsonl(workspaceId, { flow, onlyVerified: true });
    const stamp = new Date().toISOString().slice(0, 10);
    return new NextResponse(jsonl, {
      status: 200,
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "content-disposition": 'attachment; filename="taxone-training-data-' + stamp + '.jsonl"',
        "x-example-count": String(count),
        "cache-control": "no-store",
      },
    });
  });
}
