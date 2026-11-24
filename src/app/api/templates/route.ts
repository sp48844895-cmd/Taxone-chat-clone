import { NextResponse } from "next/server";

import { listTemplates } from "@/server/chat";
import { handle, requireAuth } from "@/server/http";

export async function GET() {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    return NextResponse.json({ templates: await listTemplates(auth.ctx.workspace.id) });
  });
}
