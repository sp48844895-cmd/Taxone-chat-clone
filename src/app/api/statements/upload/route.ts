import { NextResponse } from "next/server";

import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireStaff } from "@/server/http";
import { importUploadedStatement, listStatements } from "@/server/statements";

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) {
      return auth.response;
    }
    const form = await request.formData();
    const clientId = form.get("clientId");
    const file = form.get("file");
    if (typeof clientId !== "string" || clientId.length === 0) {
      return jsonError("Choose a client.", 400);
    }
    if (!(file instanceof File)) {
      return jsonError("Choose a statement file.", 400);
    }
    if (file.size > 8 * 1024 * 1024) {
      return jsonError("Statements larger than 8 MB are not accepted.", 400);
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    await importUploadedStatement(
      auth.ctx.workspace.id,
      clientId,
      { filename: file.name, mime: file.type || null, bytes },
      viewerFrom(auth.ctx),
    );
    return NextResponse.json(await listStatements(auth.ctx.workspace.id, clientId, viewerFrom(auth.ctx)), { status: 201 });
  });
}
