import { NextResponse } from "next/server";

import { fieldError, templateMessageSchema } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { sendTemplateMessage } from "@/server/chat";
import { handle, jsonError, requireStaff } from "@/server/http";

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = templateMessageSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const message = await sendTemplateMessage(
      auth.ctx.workspace.id,
      auth.ctx.user.id,
      auth.ctx.user.name,
      auth.ctx.workspace.name,
      parsed.data.clientId,
      parsed.data.templateId,
      parsed.data.params,
      viewerFrom(auth.ctx),
    );
    return NextResponse.json({ message }, { status: 201 });
  });
}
