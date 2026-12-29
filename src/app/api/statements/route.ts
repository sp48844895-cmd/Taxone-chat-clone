import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireAuth, requireStaff } from "@/server/http";
import { listStatements, pushBankTransactions, updateBankTransaction } from "@/server/statements";

const updateSchema = z.object({
  action: z.literal("update"),
  transactionId: z.string().min(1),
  ledger: z.string().trim().min(1).max(120),
  voucherKind: z.enum(["PAYMENT", "RECEIPT", "CONTRA"]),
});

const pushSchema = z.object({
  action: z.literal("push"),
  clientId: z.string().min(1),
  transactionIds: z.array(z.string().min(1)).min(1).max(200),
  bankLedger: z.string().trim().min(1).max(120),
});

const actionSchema = z.discriminatedUnion("action", [updateSchema, pushSchema]);

export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const clientId = new URL(request.url).searchParams.get("clientId");
    return NextResponse.json(await listStatements(auth.ctx.workspace.id, clientId, viewerFrom(auth.ctx)));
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
    if (parsed.data.action === "update") {
      await updateBankTransaction(auth.ctx.workspace.id, parsed.data.transactionId, parsed.data, viewer);
      return NextResponse.json({ ok: true });
    }
    await pushBankTransactions(
      auth.ctx.workspace.id,
      parsed.data.clientId,
      parsed.data.transactionIds,
      parsed.data.bankLedger,
      viewer,
    );
    return NextResponse.json(await listStatements(auth.ctx.workspace.id, parsed.data.clientId, viewer));
  });
}
