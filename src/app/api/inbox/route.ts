import { NextResponse } from "next/server";

import { getThread, listClients } from "@/server/chat";
import { handle, requireAuth } from "@/server/http";

export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const clientId = new URL(request.url).searchParams.get("clientId");
    const messages = clientId ? await getThread(auth.ctx.workspace.id, clientId) : null;
    const clients = await listClients(auth.ctx.workspace.id);
    return NextResponse.json({
      serverTime: new Date().toISOString(),
      clients,
      messages,
    });
  });
}
