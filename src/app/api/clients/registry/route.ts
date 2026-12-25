import { NextResponse } from "next/server";

import { viewerFrom } from "@/server/access";
import { listUnifiedParties } from "@/server/clients-registry";
import { handle, requireAuth } from "@/server/http";

export async function GET() {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    return NextResponse.json(await listUnifiedParties(auth.ctx.workspace.id, viewerFrom(auth.ctx)));
  });
}