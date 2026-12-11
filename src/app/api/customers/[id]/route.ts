import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { listCustomers, resetCustomerPassword, setCustomerDisabled } from "@/server/customers";
import { handle, jsonError, requireSuperAdmin } from "@/server/http";

const schema = z.object({ action: z.enum(["reset-password", "disable", "enable"]) });

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireSuperAdmin();
    if (!auth.ok) {
      return auth.response;
    }
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const { id } = await context.params;
    if (parsed.data.action === "reset-password") {
      const reset = await resetCustomerPassword(id);
      return NextResponse.json({ reset, customers: await listCustomers() }, { headers: { "cache-control": "no-store" } });
    }
    await setCustomerDisabled(id, parsed.data.action === "disable");
    return NextResponse.json({ customers: await listCustomers() });
  });
}
