import { NextResponse } from "next/server";

import { viewerFrom } from "@/server/access";
import { handle, requireAuth } from "@/server/http";
import { partySummaries } from "@/server/party-ledger";

export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const clientId = new URL(request.url).searchParams.get("clientId") || undefined;
    return NextResponse.json(await partySummaries(auth.ctx.workspace.id, viewerFrom(auth.ctx), clientId));
  });
}
