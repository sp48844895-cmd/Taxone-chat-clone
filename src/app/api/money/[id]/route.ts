import { NextResponse } from "next/server";

import { moneyEntrySchema } from "@/lib/money/schema";
import { fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireStaff } from "@/server/http";
import { deleteMoney, updateMoney } from "@/server/money";

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const parsed = moneyEntrySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    return NextResponse.json(await updateMoney(auth.ctx.workspace.id, viewerFrom(auth.ctx), id, parsed.data));
  });
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    return NextResponse.json(await deleteMoney(auth.ctx.workspace.id, viewerFrom(auth.ctx), id));
  });
}
