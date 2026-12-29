import { NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { can } from "@/lib/permissions";
import { fieldError } from "@/lib/validators";
import { clientScope, viewerFrom } from "@/server/access";
import { gstr1For, gstr3bFor } from "@/server/gst-returns";
import { handle, jsonError, requireStaff } from "@/server/http";

const schema = z.object({
  clientId: z.string().min(1),
  period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  report: z.enum(["gstr1", "gstr3b"]),
});

/** GST return working papers for one month, from the books. Amounts are whole paise. */
export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    if (!can({ via: "web", role: auth.ctx.role }, "reports.financial")) return jsonError("You cannot view GST returns.", 403);
    const parsed = schema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    const client = await prisma.client.findFirst({ where: { id: parsed.data.clientId, ...clientScope(auth.ctx.workspace.id, viewerFrom(auth.ctx)) }, select: { id: true } });
    if (!client) return jsonError("Client not found.", 404);
    const body = parsed.data.report === "gstr1" ? await gstr1For(client.id, parsed.data.period) : await gstr3bFor(client.id, parsed.data.period);
    return NextResponse.json(body);
  });
}
