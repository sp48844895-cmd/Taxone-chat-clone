import { NextResponse } from "next/server";
import { z } from "zod";

import { FIELDS } from "@/lib/excel/extract";
import { fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireAuth, requireStaff } from "@/server/http";
import { listRegisters, pushRegister, remapRegisterColumn } from "@/server/registers";

const remapSchema = z.object({
  action: z.literal("remap"),
  importId: z.string().min(1),
  field: z.enum(FIELDS),
  header: z.string().trim().min(1).max(120),
});

const pushSchema = z.object({
  action: z.literal("push"),
  importId: z.string().min(1),
  rowIds: z.array(z.string().min(1)).min(1).max(300),
});

const actionSchema = z.discriminatedUnion("action", [remapSchema, pushSchema]);

export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const clientId = new URL(request.url).searchParams.get("clientId");
    return NextResponse.json(await listRegisters(auth.ctx.workspace.id, clientId, viewerFrom(auth.ctx)));
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = actionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const viewer = viewerFrom(auth.ctx);
    if (parsed.data.action === "remap") {
      await remapRegisterColumn(auth.ctx.workspace.id, parsed.data.importId, parsed.data.field, parsed.data.header, viewer);
    } else {
      await pushRegister(auth.ctx.workspace.id, parsed.data.importId, parsed.data.rowIds, viewer);
    }
    return NextResponse.json({ ok: true });
  });
}
