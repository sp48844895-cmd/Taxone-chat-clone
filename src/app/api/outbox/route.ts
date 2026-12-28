import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { redactMailBody } from "@/lib/security/portal-policy";
import { handle, jsonError, requireAuth } from "@/server/http";

export async function GET() {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    if (auth.ctx.role !== "SUPER_ADMIN" && auth.ctx.role !== "ADMIN") {
      return jsonError("Only an admin can read the outbox.", 403);
    }
    const mail = await prisma.outboxMail.findMany({
      where: { workspaceId: auth.ctx.workspace.id },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    // Once real mail delivery is configured the recipient gets the link by
    // email, so the log must not hand the same one-time link to the firm.
    const delivered = Boolean(process.env.RESEND_API_KEY?.trim() || process.env.SMTP_HOST?.trim());
    return NextResponse.json({
      mail: mail.map((item) => ({
        id: item.id,
        to: item.toAddress,
        subject: item.subject,
        body: delivered ? redactMailBody(item.body) : item.body,
        createdAt: item.createdAt.toISOString(),
      })),
    });
  });
}
