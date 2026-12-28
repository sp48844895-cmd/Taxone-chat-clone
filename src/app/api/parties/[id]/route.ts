import { NextResponse } from "next/server";
import { z } from "zod";

import { prisma } from "@/lib/db";
import { checkGstin, isEmail, toE164 } from "@/lib/identity";
import { fieldError } from "@/lib/validators";
import { clientScope, viewerFrom } from "@/server/access";
import { ChatError } from "@/server/errors";
import { handle, jsonError, requireStaff } from "@/server/http";

const schema = z.object({
  name: z.string().trim().min(1).max(120),
  gstin: z.string().trim().max(20).optional(),
  phone: z.string().trim().max(20).optional(),
  email: z.string().trim().max(200).optional(),
});

/** Edits one saved party from the Parties page. */
export async function PUT(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    const party = await prisma.party.findFirst({
      where: { id, workspaceId: auth.ctx.workspace.id, client: clientScope(auth.ctx.workspace.id, viewerFrom(auth.ctx)) },
    });
    if (!party) throw new ChatError("Party not found.", 404);
    const gstin = (parsed.data.gstin ?? "").trim().toUpperCase();
    if (gstin && gstin !== "UNREGISTERED") {
      const checked = checkGstin(gstin);
      if (!checked.ok) throw new ChatError(checked.reason, 400);
    }
    const phone = parsed.data.phone?.trim() ? toE164(parsed.data.phone) : "";
    if (parsed.data.phone?.trim() && !phone) throw new ChatError("Phone must be like +919820011223.", 400);
    const email = (parsed.data.email ?? "").trim().toLowerCase();
    if (email && !isEmail(email)) throw new ChatError("Enter a valid email.", 400);
    const clash = gstin || phone
      ? await prisma.party.findFirst({
          where: { clientId: party.clientId, id: { not: party.id }, OR: [gstin ? { gstin } : undefined, phone ? { phone } : undefined].filter((item) => item !== undefined) },
          select: { name: true },
        })
      : null;
    if (clash) throw new ChatError("Duplicate of " + clash.name + ". Another party already uses this GSTIN or phone.", 409);
    const name = parsed.data.name.trim();
    const updated = await prisma.$transaction(async (tx) => {
      const saved = await tx.party.update({
        where: { id: party.id },
        data: { name, gstin, phone: phone ?? "", email, state: gstin.length >= 2 && gstin !== "UNREGISTERED" ? gstin.slice(0, 2) : "" },
      });
      if (name.toLowerCase() !== party.name.toLowerCase()) {
        await tx.voucherDraft.updateMany({ where: { clientId: party.clientId, partyLedger: { equals: party.name, mode: "insensitive" } }, data: { partyLedger: name } });
      }
      return saved;
    });
    return NextResponse.json({ party: updated });
  });
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const { id } = await context.params;
    const party = await prisma.party.findFirst({
      where: { id, workspaceId: auth.ctx.workspace.id, client: clientScope(auth.ctx.workspace.id, viewerFrom(auth.ctx)) },
      select: { id: true },
    });
    if (!party) throw new ChatError("Party not found.", 404);
    await prisma.party.delete({ where: { id: party.id } });
    return NextResponse.json({ ok: true });
  });
}
