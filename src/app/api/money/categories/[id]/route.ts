import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireStaff } from "@/server/http";
import { deleteCategory, renameCategory } from "@/server/money";

const schema = z.object({ name: z.string().trim().min(2).max(40) });

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    return NextResponse.json(await renameCategory(auth.ctx.workspace.id, viewerFrom(auth.ctx), id, parsed.data.name));
  });
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    return NextResponse.json(await deleteCategory(auth.ctx.workspace.id, viewerFrom(auth.ctx), id));
  });
}
