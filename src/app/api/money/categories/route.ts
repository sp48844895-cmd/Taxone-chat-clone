import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireStaff } from "@/server/http";
import { addCategory } from "@/server/money";

const schema = z.object({ clientId: z.string().min(1), type: z.enum(["INCOME", "EXPENSE"]), name: z.string().trim().min(2).max(40) });

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    return NextResponse.json({ category: await addCategory(auth.ctx.workspace.id, viewerFrom(auth.ctx), parsed.data) });
  });
}
