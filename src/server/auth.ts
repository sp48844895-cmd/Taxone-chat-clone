import "server-only";

import { createHash, randomBytes } from "crypto";

import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { connection } from "next/server";

import { prisma } from "@/lib/db";
import { SESSION_COOKIE } from "@/lib/session";
import { whatsappStatus } from "@/lib/whatsapp/send";
import type { Role, SessionView } from "@/lib/types";

export { SESSION_COOKIE };
const SESSION_DAYS = 14;

export type AuthContext = {
  user: { id: string; email: string; name: string };
  role: Role;
  clientId: string | null;
  workspace: { id: string; name: string; slug: string };
};

function sessionSecret(): string {
  const secret = process.env.SESSION_SECRET?.trim();
  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET must be set to at least 16 characters.");
  }
  return secret;
}

export function hashToken(token: string): string {
  return createHash("sha256").update(`${sessionSecret()}:${token}`).digest("hex");
}

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export async function setSessionCookie(token: string): Promise<void> {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * SESSION_DAYS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export async function openSession(userId: string): Promise<void> {
  const token = newSessionToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await prisma.session.create({
    data: { userId, tokenHash: hashToken(token), expiresAt },
  });
  await setSessionCookie(token);
}

export async function getAuthContext(): Promise<AuthContext | null> {
  await connection();
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) {
    return null;
  }
  let tokenHash: string;
  try {
    tokenHash = hashToken(token);
  } catch {
    return null;
  }
  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: {
      user: {
        include: {
          memberships: {
            include: { workspace: true },
            orderBy: { createdAt: "asc" },
            take: 1,
          },
        },
      },
    },
  });
  if (!session) {
    return null;
  }
  if (session.expiresAt.getTime() <= Date.now()) {
    await prisma.session.delete({ where: { id: session.id } }).catch(() => undefined);
    return null;
  }
  const membership = session.user.memberships[0];
  if (!membership) {
    return null;
  }
  if (membership.workspace.disabledAt && membership.role !== "SUPER_ADMIN") {
    return null;
  }
  return {
    user: {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
    },
    role: membership.role,
    clientId: membership.clientId,
    workspace: {
      id: membership.workspace.id,
      name: membership.workspace.name,
      slug: membership.workspace.slug,
    },
  };
}

export function toSessionView(ctx: AuthContext): SessionView {
  return {
    user: {
      id: ctx.user.id,
      name: ctx.user.name,
      email: ctx.user.email,
      role: ctx.role,
    },
    workspace: ctx.workspace,
    whatsapp: whatsappStatus(),
  };
}

export async function destroyCurrentSession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    try {
      await prisma.session.deleteMany({ where: { tokenHash: hashToken(token) } });
    } catch {
      // Cookie is cleared even if the secret or row is missing.
    }
  }
  await clearSessionCookie();
}
