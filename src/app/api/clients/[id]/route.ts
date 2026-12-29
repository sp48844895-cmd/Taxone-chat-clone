import { NextResponse } from "next/server";

import { clientPatchSchema, fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { deleteClient, updateClient } from "@/server/chat";
import { handle, jsonError, requireStaff } from "@/server/http";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: Context) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) {
      return auth.response;
    }
    const { id } = await context.params;
    const parsed = clientPatchSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const client = await updateClient(auth.ctx.workspace.id, id, parsed.data, viewerFrom(auth.ctx));
    return NextResponse.json({ client });
  });
}

export async function DELETE(_request: Request, context: Context) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) {
      return auth.response;
    }
    const { id } = await context.params;
    await deleteClient(auth.ctx.workspace.id, id, viewerFrom(auth.ctx));
    return NextResponse.json({ ok: true });
  });
}
