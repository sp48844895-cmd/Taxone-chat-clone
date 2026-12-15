import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { bookDetail, deleteVoucher, retryVoucher, undoVoucher } from "@/server/books";
import { handle, jsonError, requireAuth } from "@/server/http";

const actionSchema = z.object({ action: z.enum(["retry", "undo", "delete"]) });

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const { id } = await context.params;
    return NextResponse.json(await bookDetail(auth.ctx.workspace.id, id, viewerFrom(auth.ctx)));
  });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = actionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const { id } = await context.params;
    const viewer = viewerFrom(auth.ctx);
    if (parsed.data.action === "delete") {
      return NextResponse.json(await deleteVoucher(auth.ctx.workspace.id, id, viewer));
    }
    if (parsed.data.action === "retry") {
      await retryVoucher(auth.ctx.workspace.id, id, viewer);
    } else {
      await undoVoucher(auth.ctx.workspace.id, id, viewer);
    }
    return NextResponse.json(await bookDetail(auth.ctx.workspace.id, id, viewer));
  });
}
