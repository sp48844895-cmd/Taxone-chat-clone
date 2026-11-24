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
    await openSession(user.id);
    return NextResponse.json(
      toSessionView({
        user: { id: user.id, email: user.email, name: user.name },
        role: membership.role,
        workspace: {
          id: membership.workspace.id,
          name: membership.workspace.name,
          slug: membership.workspace.slug,
        },
      }),
    );
  });
}
