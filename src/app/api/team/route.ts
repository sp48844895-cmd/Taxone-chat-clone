import { NextResponse } from "next/server";

import { fieldError, staffSchema } from "@/lib/validators";
import { hashPassword } from "@/server/auth";
import { addStaff, listTeam } from "@/server/chat";
import { handle, jsonError, requireAdmin, requireStaff } from "@/server/http";

export async function GET() {
  return handle(async () => {
    // The member list holds staff emails: not for portal logins.
    const auth = await requireStaff();
    if (!auth.ok) {
      return auth.response;
    }
    return NextResponse.json({ members: await listTeam(auth.ctx.workspace.id) });
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = staffSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    await addStaff(auth.ctx.workspace.id, {
      name: parsed.data.name,
      email: parsed.data.email,
      passwordHash: await hashPassword(parsed.data.password),
    });
    return NextResponse.json({ members: await listTeam(auth.ctx.workspace.id) }, { status: 201 });
  });
}
