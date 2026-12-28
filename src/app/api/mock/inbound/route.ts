import { NextResponse } from "next/server";

import { fieldError, mockInboundSchema } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { simulateInbound } from "@/server/chat";
import { handle, jsonError, requireAuth } from "@/server/http";
import { loadWhatsappRuntime } from "@/server/wa-runtime";

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    // The simulator writes messages as if a customer sent them. It is a
    // developer tool: never for portal clients, never while WhatsApp is live.
    if (auth.ctx.role === "CLIENT") {
      return jsonError("Not available on a client login.", 403);
    }
    if ((await loadWhatsappRuntime()).mode === "live") {
      return jsonError("Inbound simulation is off while WhatsApp is live.", 403);
    }
    const parsed = mockInboundSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    await simulateInbound(
      auth.ctx.workspace.id,
      parsed.data.clientId,
      parsed.data.kind,
      parsed.data.body,
      viewerFrom(auth.ctx),
      parsed.data.file,
    );
    return NextResponse.json({ ok: true }, { status: 201 });
  });
}
