import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";

import { clientAddress, rateLimit } from "@/lib/security/rate-limit";
import { getAuthContext, type AuthContext } from "@/server/auth";
import { ChatError } from "@/server/errors";

export function jsonError(message: string, status: number): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

export async function requireAuth(): Promise<
  { ok: true; ctx: AuthContext } | { ok: false; response: NextResponse }
> {
  try {
    const ctx = await getAuthContext();
    if (!ctx) {
      return { ok: false, response: jsonError("Sign in required.", 401) };
    }
    return { ok: true, ctx };
  } catch (error) {
    unstable_rethrow(error);
    console.error(error);
    return { ok: false, response: jsonError("Could not read the session.", 500) };
  }
}

/**
 * For anything that changes data. A portal (CLIENT) login is read-only: it may
 * look at its own books but never create, edit or delete through the API.
 */
export async function requireStaff(): Promise<
  { ok: true; ctx: AuthContext } | { ok: false; response: NextResponse }
> {
  const auth = await requireAuth();
  if (!auth.ok) {
    return auth;
  }
  if (auth.ctx.role === "CLIENT") {
    return { ok: false, response: jsonError("Only your accountant can change this.", 403) };
  }
  return auth;
}

export async function requireAdmin(): Promise<
  { ok: true; ctx: AuthContext } | { ok: false; response: NextResponse }
> {
  const auth = await requireAuth();
  if (!auth.ok) {
    return auth;
  }
  if (auth.ctx.role !== "ADMIN" && auth.ctx.role !== "SUPER_ADMIN") {
    return { ok: false, response: jsonError("Only an admin can do that.", 403) };
  }
  return auth;
}

export async function requireSuperAdmin(): Promise<
  { ok: true; ctx: AuthContext } | { ok: false; response: NextResponse }
> {
  const auth = await requireAuth();
  if (!auth.ok) {
    return auth;
  }
  if (auth.ctx.role !== "SUPER_ADMIN") {
    return { ok: false, response: jsonError("Only the Super Admin can do that.", 403) };
  }
  return auth;
}

export async function handle(action: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await action();
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ChatError) {
      return jsonError(error.message, error.status);
    }
    console.error(error);
    return jsonError("Something went wrong.", 500);
  }
}

/**
 * Refuses a caller who has made too many attempts. Returns the 429 response
 * to send, or null to carry on. Keys are per address and, where given, per
 * account, so one address cannot hammer many accounts and many addresses
 * cannot hammer one.
 */
export function tooMany(request: Request, name: string, limit: number, windowMs: number, subject = ""): NextResponse | null {
  const keys = [name + ":ip:" + clientAddress(request.headers), ...(subject ? [name + ":id:" + subject.toLowerCase()] : [])];
  for (const key of keys) {
    const result = rateLimit(key, limit, windowMs);
    if (!result.allowed) {
      const response = jsonError("Too many attempts. Try again in " + Math.ceil(result.retryAfterSeconds / 60) + " minute(s).", 429);
      response.headers.set("retry-after", String(result.retryAfterSeconds));
      return response;
    }
  }
  return null;
}
