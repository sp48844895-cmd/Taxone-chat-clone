import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { handle, jsonError, requireAdmin, requireAuth } from "@/server/http";

const select = { bankName: true, bankAccount: true, bankIfsc: true, upiId: true } as const;

export async function GET() {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    return NextResponse.json(await prisma.workspace.findUnique({ where: { id: auth.ctx.workspace.id }, select }));
  });
}

export async function PUT(request: Request) {
  return handle(async () => {
    const auth = await requireAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!body) {
      return jsonError("Send the bank details.", 400);
    }
    const text = (key: string, max: number) => (typeof body[key] === "string" ? (body[key] as string).trim().slice(0, max) : "");
    const data = { bankName: text("bankName", 80), bankAccount: text("bankAccount", 34), bankIfsc: text("bankIfsc", 11).toUpperCase(), upiId: text("upiId", 80) };
    if (data.bankIfsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(data.bankIfsc)) {
      return jsonError("IFSC should look like HDFC0001234.", 400);
    }
    if (data.upiId && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(data.upiId)) {
      return jsonError("UPI ID should look like name@bank.", 400);
    }
    if (data.bankAccount && !/^[0-9A-Za-z]{5,34}$/.test(data.bankAccount)) {
      return jsonError("Account number should have 5 to 34 letters or digits.", 400);
    }
    return NextResponse.json(await prisma.workspace.update({ where: { id: auth.ctx.workspace.id }, data, select }));
  });
}
