import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { blockNumber, createCustomer, listApprovalQueue, unblockNumber } from "@/server/customers";
import { handle, jsonError, requireSuperAdmin } from "@/server/http";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("approve"),
    phone: z.string().trim().min(8).max(24),
    name: z.string().trim().max(120).optional().default(""),
    email: z.string().trim().max(200).optional().default(""),
  }),
  z.object({ action: z.literal("block"), phone: z.string().trim().min(8).max(24) }),
  z.object({ action: z.literal("unblock"), phone: z.string().trim().min(8).max(24) }),
]);

export async function GET() {
  return handle(async () => {
    const auth = await requireSuperAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    return NextResponse.json(await listApprovalQueue());
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireSuperAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const body = parsed.data;
    if (body.action === "approve") {
      const created = await createCustomer({ phone: body.phone, name: body.name, email: body.email });
      return NextResponse.json({ created, ...(await listApprovalQueue()) }, { headers: { "cache-control": "no-store" } });
    }
    if (body.action === "block") {
      await blockNumber(body.phone);
    } else {
      await unblockNumber(body.phone);
    }
    return NextResponse.json(await listApprovalQueue());
  });
}
