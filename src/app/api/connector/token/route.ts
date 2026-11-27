import { NextResponse } from "next/server";
import { z } from "zod";

import { listUnregistered } from "@/server/chat";
import { fieldError } from "@/lib/validators";
import { handle, jsonError, requireAdmin } from "@/server/http";
import { createConnectorToken, listConnectorTokens, revokeConnectorToken } from "@/server/tally";

const createSchema = z.object({
  label: z.string().trim().min(1).max(80),
});

export async function GET() {
  return handle(async () => {
    const auth = await requireAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    const [tokens, unregistered] = await Promise.all([
      listConnectorTokens(auth.ctx.workspace.id),
      listUnregistered(auth.ctx.workspace.id),
    ]);
    return NextResponse.json({ tokens, unregistered });
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = createSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const created = await createConnectorToken(auth.ctx.workspace.id, parsed.data.label);
    return NextResponse.json({ token: created }, { status: 201 });
  });
}

export async function DELETE(request: Request) {
  return handle(async () => {
    const auth = await requireAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    const id = new URL(request.url).searchParams.get("id");
    if (!id) {
      return jsonError("Missing token id.", 400);
    }
    await revokeConnectorToken(auth.ctx.workspace.id, id);
    return NextResponse.json({ tokens: await listConnectorTokens(auth.ctx.workspace.id) });
  });
}
