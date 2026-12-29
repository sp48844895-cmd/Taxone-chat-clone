import { NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { fieldError } from "@/lib/validators";
import { hashPassword } from "@/server/auth";
import { handle, jsonError, requireAuth, tooMany } from "@/server/http";
import { acceptPortalToken, clientForPasswordReset, sendPortalInvite } from "@/server/portal";

const setSchema = z.object({ action: z.literal("set"), token: z.string().min(10), password: z.string().min(8).max(200) });
const forgotSchema = z.object({ action: z.literal("forgot"), email: z.string().email() });
const changeSchema = z.object({ action: z.literal("change"), password: z.string().min(8).max(200) });
const resendSchema = z.object({ action: z.literal("resend"), clientId: z.string().min(1) });
const schema = z.discriminatedUnion("action", [setSchema, forgotSchema, changeSchema, resendSchema]);

export async function POST(request: Request) {
  return handle(async () => {
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    if (parsed.data.action === "set" || parsed.data.action === "forgot") {
      // Token guessing and reset-mail flooding both come through here.
      const limited = tooMany(request, "portal-" + parsed.data.action, 8, 15 * 60_000, parsed.data.action === "forgot" ? parsed.data.email : "");
      if (limited) return limited;
    }
    if (parsed.data.action === "set") {
      await acceptPortalToken(parsed.data.token, parsed.data.password);
      return NextResponse.json({ ok: true });
    }
    if (parsed.data.action === "forgot") {
      const client = await clientForPasswordReset(parsed.data.email.toLowerCase());
      if (client) {
        await sendPortalInvite(client.workspaceId, client.id);
      }
      return NextResponse.json({ ok: true });
    }
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    if (parsed.data.action === "resend") {
      if (auth.ctx.role !== "SUPER_ADMIN" && auth.ctx.role !== "ADMIN") {
        return jsonError("Only an admin can resend a password link.", 403);
      }
      await sendPortalInvite(auth.ctx.workspace.id, parsed.data.clientId);
      return NextResponse.json({ ok: true });
    }
    await prisma.user.update({ where: { id: auth.ctx.user.id }, data: { passwordHash: await hashPassword(parsed.data.password) } });
    return NextResponse.json({ ok: true });
  });
}
