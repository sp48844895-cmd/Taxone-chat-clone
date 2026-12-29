import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireStaff } from "@/server/http";
import { createInvoice } from "@/server/invoices";

const schema = z.object({
  clientId: z.string().min(1),
  kind: z.enum(["SALES", "PURCHASE"]),
  party: z.string().trim().min(2).max(120),
  gstin: z.string().trim().max(15).optional().default(""),
  partyState: z.string().trim().max(60).optional().default(""),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  number: z.string().trim().max(40).optional().default(""),
  mode: z.enum(["cash", "bank", "credit"]),
  bankName: z.string().trim().max(80).optional().default(""),
  narration: z.string().trim().max(240).optional().default(""),
  roundOff: z.boolean().optional().default(false),
  lines: z
    .array(
      z.object({
        description: z.string().trim().min(1).max(120),
        hsn: z.string().trim().max(16).optional().default(""),
        quantity: z.number().positive().max(1e9),
        unit: z.string().trim().max(20).optional().default(""),
        rate: z.number().min(0).max(1e10),
        gstRate: z.number().min(0).max(40),
      }),
    )
    .min(1)
    .max(200),
});

/** Saves a sale or purchase invoice entered on the desk. */
export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    const invoice = await createInvoice(auth.ctx.workspace.id, viewerFrom(auth.ctx), auth.ctx.user.name, parsed.data);
    return NextResponse.json({ invoice }, { status: 201 });
  });
}
