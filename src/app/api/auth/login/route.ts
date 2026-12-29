import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { normalizePhone } from "@/lib/phone";
import { fieldError, loginSchema } from "@/lib/validators";
import { openSession, toSessionView, verifyPassword } from "@/server/auth";
import { handle, jsonError, tooMany } from "@/server/http";

export async function POST(request: Request) {
  return handle(async () => {
    const parsed = loginSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const identifier = parsed.data.email.trim();
    // Ten tries in ten minutes per address and per account: enough for a
    // person who forgot their password, not for guessing one.
    const limited = tooMany(request, "login", 10, 10 * 60_000, identifier);
    if (limited) return limited;
    let email = identifier.toLowerCase();
    if (!identifier.includes("@")) {
      // Customers can sign in with the WhatsApp number linked to their account.
      const phone = normalizePhone(identifier);
      const customer = phone ? await prisma.workspace.findUnique({ where: { customerPhone: phone } }) : null;
      const owner = customer
        ? await prisma.membership.findFirst({
            where: { workspaceId: customer.id, role: "ADMIN" },
            orderBy: { createdAt: "asc" },
            include: { user: { select: { email: true } } },
          })
        : null;
      email = owner?.user.email ?? "";
    }
    const user = email
      ? await prisma.user.findUnique({
          where: { email },
          include: { memberships: { include: { workspace: true }, orderBy: { createdAt: "asc" }, take: 1 } },
        })
      : null;
    const membership = user?.memberships[0];
    if (!user || !membership || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      return jsonError("Email/number or password is wrong.", 401);
    }
    if (membership.workspace.disabledAt && membership.role !== "SUPER_ADMIN") {
      return jsonError("This account is disabled. Please contact the admin.", 403);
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
