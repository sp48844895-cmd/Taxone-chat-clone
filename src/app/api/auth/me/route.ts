import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { toSessionView } from "@/server/auth";
import { handle, requireAuth } from "@/server/http";

export async function GET() {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const view = toSessionView(auth.ctx);
    const workspace = await prisma.workspace.findUnique({ where: { id: auth.ctx.workspace.id }, select: { customerPhone: true } });
    return NextResponse.json({ ...view, workspace: { ...view.workspace, customer: Boolean(workspace?.customerPhone) } });
  });
}
