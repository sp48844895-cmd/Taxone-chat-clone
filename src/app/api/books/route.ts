import { NextResponse } from "next/server";

import { viewerFrom } from "@/server/access";
import { exportBooks, listBooks } from "@/server/books";
import { handle, requireAuth } from "@/server/http";

export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const url = new URL(request.url);
    const filters = {
      clientId: url.searchParams.get("clientId") || undefined,
      from: url.searchParams.get("from") || undefined,
      to: url.searchParams.get("to") || undefined,
      kind: url.searchParams.get("kind") || undefined,
      status: url.searchParams.get("status") || undefined,
      source: url.searchParams.get("source") || undefined,
    };
    const viewer = viewerFrom(auth.ctx);
    const format = url.searchParams.get("format");
    if (format === "csv" || format === "xlsx") {
      const file = await exportBooks(auth.ctx.workspace.id, viewer, format, filters);
      const body = typeof file.body === "string" ? file.body : new Uint8Array(file.body);
      return new NextResponse(body, {
        headers: {
          "content-type": file.mime,
          "content-disposition": `attachment; filename="${file.filename}"`,
        },
      });
    }
    return NextResponse.json(await listBooks(auth.ctx.workspace.id, viewer, filters));
  });
}
