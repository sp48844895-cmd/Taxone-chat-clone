import { NextResponse } from "next/server";

import { viewerFrom } from "@/server/access";
import { handle, requireAuth } from "@/server/http";
import { moneyFile } from "@/server/money";

/** The bill photo / PDF an entry was read from. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const file = await moneyFile(auth.ctx.workspace.id, viewerFrom(auth.ctx), id);
    return new NextResponse(new Uint8Array(file.bytes), {
      headers: { "content-type": file.mime, "content-disposition": 'inline; filename="' + file.filename.replace(/["\r\n]/g, "") + '"', "cache-control": "private, no-store" },
    });
  });
}
