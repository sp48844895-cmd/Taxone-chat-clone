import { NextResponse } from "next/server";

import { viewerFrom } from "@/server/access";
import { loadClientProfile } from "@/server/clients-registry";
import { handle, jsonError, requireAuth } from "@/server/http";

export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const url = new URL(request.url);
    const clientId = url.searchParams.get("clientId")?.trim() ?? "";
    const ledgerId = url.searchParams.get("ledgerId")?.trim() ?? "";
    if (!clientId || !ledgerId) return jsonError("clientId and ledgerId are required.", 400);
    return NextResponse.json(
      await loadClientProfile(auth.ctx.workspace.id, viewerFrom(auth.ctx), clientId, ledgerId),
    );
  });
}