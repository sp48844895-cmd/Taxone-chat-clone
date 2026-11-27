import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { setAssignments } from "@/server/chat";
import { handle, jsonError, requireAdmin } from "@/server/http";

const schema = z.object({
  userIds: z.array(z.string().min(1)).max(50),
});

export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const { id } = await context.params;
    await setAssignments(auth.ctx.workspace.id, id, parsed.data.userIds);
    return NextResponse.json({ ok: true });
  });
}
