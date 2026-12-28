import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { prisma } from "@/lib/db";
import { clientScope, viewerFrom } from "@/server/access";
import { handle, jsonError, requireAuth, requireStaff } from "@/server/http";
import { listParties, saveParty } from "@/server/parties";

const schema = z.object({
  clientId: z.string().min(1),
  name: z.string().trim().min(1).max(120),
  gstin: z.string().trim().max(20).optional(),
  phone: z.string().trim().max(20).optional(),
  email: z.string().trim().max(200).optional(),
  decision: z.enum(["update", "new", "cancel"]).optional(),
});

export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const clientId = new URL(request.url).searchParams.get("clientId") || "";
    const viewer = viewerFrom(auth.ctx);
    if (!clientId) {
      const clients = await prisma.client.findMany({
        where: clientScope(auth.ctx.workspace.id, viewer),
        orderBy: { name: "asc" },
        select: { id: true, name: true },
      });
      return NextResponse.json({ clients, parties: [], policy: { gstin: true, phone: true, email: false } });
    }
    return NextResponse.json(await listParties(auth.ctx.workspace.id, clientId, viewerFrom(auth.ctx)));
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const saved = await saveParty(auth.ctx.workspace.id, parsed.data.clientId, parsed.data, viewerFrom(auth.ctx));
    return NextResponse.json({ party: saved });
  });
}
