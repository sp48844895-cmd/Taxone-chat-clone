import { NextResponse } from "next/server";

import { fieldError, textMessageSchema } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { sendText } from "@/server/chat";
import { handle, jsonError, requireStaff } from "@/server/http";

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = textMessageSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const message = await sendText(
      auth.ctx.workspace.id,
      auth.ctx.user.id,
      parsed.data.clientId,
      parsed.data.body,
      viewerFrom(auth.ctx),
    );
    return NextResponse.json({ message }, { status: 201 });
  });
}
