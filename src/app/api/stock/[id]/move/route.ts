import { NextResponse } from "next/server";

import { stockMoveSchema } from "@/lib/stock/schema";
import { fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireStaff } from "@/server/http";
import { deleteMovement, moveStock } from "@/server/stock";

/** Manual stock in / out / adjustment for one item. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const parsed = stockMoveSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    return NextResponse.json(await moveStock(auth.ctx.workspace.id, viewerFrom(auth.ctx), id, parsed.data));
  });
}

/** Removes a manual movement: ?moveId=. */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const moveId = new URL(request.url).searchParams.get("moveId") ?? "";
    if (!moveId) return jsonError("moveId is required.", 400);
    return NextResponse.json(await deleteMovement(auth.ctx.workspace.id, viewerFrom(auth.ctx), id, moveId));
  });
}
