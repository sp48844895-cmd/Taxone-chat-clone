import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { fieldError, registerSchema } from "@/lib/validators";
import { hashPassword, openSession, toSessionView } from "@/server/auth";
import { isUniqueViolation } from "@/server/errors";
import { slugifyFirm } from "@/server/chat";
import { handle, jsonError, tooMany } from "@/server/http";

export async function POST(request: Request) {
  return handle(async () => {
    const parsed = registerSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const limited = tooMany(request, "register", 5, 60 * 60_000);
    if (limited) return limited;
    const email = parsed.data.email.toLowerCase();
    const slug = await slugifyFirm(parsed.data.firmName);
    try {
      const user = await prisma.user.create({
        data: {
          email,
          name: parsed.data.name.trim(),
          passwordHash: await hashPassword(parsed.data.password),
          memberships: {
            create: {
              role: "ADMIN",
              workspace: { create: { name: parsed.data.firmName.trim(), slug } },
            },
          },
        },
        include: { memberships: { include: { workspace: true } } },
      });
      const membership = user.memberships[0];
      if (!membership) {
        return jsonError("The firm could not be created.", 500);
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
    } catch (error) {
      if (isUniqueViolation(error)) {
        return jsonError("That email is already in use.", 409);
      }
      throw error;
    }
  });
}
