import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { fieldError, loginSchema } from "@/lib/validators";
import { openSession, toSessionView, verifyPassword } from "@/server/auth";
import { handle, jsonError } from "@/server/http";

export async function POST(request: Request) {
  return handle(async () => {
    const parsed = loginSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const user = await prisma.user.findUnique({
      where: { email: parsed.data.email.toLowerCase() },
      include: { memberships: { include: { workspace: true }, orderBy: { createdAt: "asc" }, take: 1 } },
    });
    const membership = user?.memberships[0];
    if (!user || !membership || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      return jsonError("Email or password is wrong.", 401);
    }
    if (membership.role === "CLIENT" && membership.clientId) {
      const client = await prisma.client.findUnique({ where: { id: membership.clientId } });
      const approval = client
        ? await prisma.phoneApproval.findUnique({ where: { workspaceId_phone: { workspaceId: membership.workspaceId, phone: client.phone } } })
        : null;
      const expired = Boolean(approval?.expiresAt && approval.expiresAt.getTime() < Date.now());
      if (!approval || approval.status !== "APPROVED" || expired) {
        return jsonError("This portal login is blocked or the approval has expired.", 403);
      }
    }
    await openSession(user.id);
    return NextResponse.json(
      toSessionView({
        user: { id: user.id, email: user.email, name: user.name },
        role: membership.role,
        clientId: membership.clientId,
        workspace: {
          id: membership.workspace.id,
          name: membership.workspace.name,
          slug: membership.workspace.slug,
        },
      }),
    );
  });
}
