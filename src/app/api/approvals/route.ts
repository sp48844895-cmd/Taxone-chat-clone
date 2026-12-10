import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { listApprovals, setApproval } from "@/server/approvals";
import { handle, jsonError, requireAuth } from "@/server/http";

const schema = z.object({
  phone: z.string().min(8),
  status: z.enum(["APPROVED", "BLOCKED", "PENDING"]),
  expiresAt: z.string().optional().nullable(),
});

export async function GET() {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    if (auth.ctx.role !== "SUPER_ADMIN" && auth.ctx.role !== "ADMIN") {
      return jsonError("Only an admin can review numbers.", 403);
    }
    return NextResponse.json(await listApprovals(auth.ctx.workspace.id));
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    if (auth.ctx.role !== "SUPER_ADMIN" && auth.ctx.role !== "ADMIN") {
      return jsonError("Only an admin can review numbers.", 403);
    }
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    await setApproval(auth.ctx.workspace.id, parsed.data.phone, parsed.data.status, parsed.data.expiresAt ?? null);
    return NextResponse.json(await listApprovals(auth.ctx.workspace.id));
  });
}
