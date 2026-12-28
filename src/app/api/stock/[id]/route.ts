import { NextResponse } from "next/server";

import { stockItemSchema } from "@/lib/stock/schema";
import { fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireAuth, requireStaff } from "@/server/http";
import { deleteItem, itemLedger, updateItem } from "@/server/stock";

/** One item with its movement ledger. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    return NextResponse.json(await itemLedger(auth.ctx.workspace.id, viewerFrom(auth.ctx), id));
  });
}

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const parsed = stockItemSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    return NextResponse.json(await updateItem(auth.ctx.workspace.id, viewerFrom(auth.ctx), id, parsed.data));
  });
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    return NextResponse.json(await deleteItem(auth.ctx.workspace.id, viewerFrom(auth.ctx), id));
  });
}
