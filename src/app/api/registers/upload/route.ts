import { NextResponse } from "next/server";

import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireStaff } from "@/server/http";
import { importUploadedRegister, listRegisters } from "@/server/registers";

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) {
      return auth.response;
    }
    const form = await request.formData();
    const clientId = form.get("clientId");
    const file = form.get("file");
    if (typeof clientId !== "string" || !(file instanceof File)) {
      return jsonError("Choose a client and a workbook.", 400);
    }
    if (file.size > 8 * 1024 * 1024) {
      return jsonError("Workbooks larger than 8 MB are not accepted.", 400);
    }
    await importUploadedRegister(
      auth.ctx.workspace.id,
      clientId,
      { filename: file.name, bytes: Buffer.from(await file.arrayBuffer()) },
      viewerFrom(auth.ctx),
    );
    return NextResponse.json(await listRegisters(auth.ctx.workspace.id, clientId, viewerFrom(auth.ctx)), { status: 201 });
  });
}
