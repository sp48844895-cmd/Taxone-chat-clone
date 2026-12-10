import { NextResponse } from "next/server";

import { handle, jsonError, requireAuth } from "@/server/http";
import { assertPortalOpen, portalHome } from "@/server/portal";

export async function GET() {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    if (auth.ctx.role !== "CLIENT" || !auth.ctx.clientId) {
      return jsonError("This page is for a client login.", 403);
    }
    await assertPortalOpen(auth.ctx.workspace.id, auth.ctx.clientId);
    return NextResponse.json(await portalHome(auth.ctx.workspace.id, auth.ctx.clientId));
  });
}
