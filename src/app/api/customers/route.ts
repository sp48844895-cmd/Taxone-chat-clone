import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { createCustomer, listCustomers } from "@/server/customers";
import { handle, jsonError, requireSuperAdmin } from "@/server/http";

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  phone: z.string().trim().min(8).max(24),
  email: z.string().trim().max(200).optional().default(""),
});

export async function GET() {
  return handle(async () => {
    const auth = await requireSuperAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    return NextResponse.json({ customers: await listCustomers() });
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
    const created = await createCustomer(parsed.data);
    return NextResponse.json(
      { created, customers: await listCustomers() },
      { status: 201, headers: { "cache-control": "no-store" } },
    );
  });
}
