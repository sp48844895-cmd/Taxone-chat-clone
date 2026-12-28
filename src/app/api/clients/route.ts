import { NextResponse } from "next/server";

import { clientSchema, fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { createClient, listClients } from "@/server/chat";
import { handle, jsonError, requireAuth, requireStaff } from "@/server/http";

export async function GET() {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    return NextResponse.json({ clients: await listClients(auth.ctx.workspace.id, viewerFrom(auth.ctx)) });
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = clientSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const client = await createClient(auth.ctx.workspace.id, parsed.data, viewerFrom(auth.ctx));
    return NextResponse.json({ client }, { status: 201 });
  });
}
