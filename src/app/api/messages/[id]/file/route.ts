import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { clientScope, viewerFrom } from "@/server/access";
import { handle, jsonError, requireAuth } from "@/server/http";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const { id } = await context.params;
    const viewer = viewerFrom(auth.ctx);
    const message = await prisma.message.findFirst({
      where: { id, workspaceId: auth.ctx.workspace.id, client: clientScope(auth.ctx.workspace.id, viewer) },
      include: { file: true },
    });
    if (!message?.file) {
      return jsonError("That file is not on this desk.", 404);
    }
    return new NextResponse(new Uint8Array(message.file.bytes), {
      headers: {
        "content-type": message.file.mime,
        "content-disposition": `attachment; filename="${message.file.filename.replaceAll('"', "")}"`,
        "cache-control": "private, no-store",
      },
    });
  });
}
