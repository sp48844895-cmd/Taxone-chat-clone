import { NextResponse } from "next/server";
import { z } from "zod";

import { moneyEntrySchema } from "@/lib/money/schema";
import { fieldError } from "@/lib/validators";
import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireAuth, requireStaff } from "@/server/http";
import { createMoney, exportMoney, listMoney } from "@/server/money";

const createSchema = moneyEntrySchema.extend({ clientId: z.string().min(1) });

function filtersFrom(url: URL) {
  const date = (value: string | null) => (value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : undefined);
  return {
    clientId: url.searchParams.get("clientId") || undefined,
    from: date(url.searchParams.get("from")),
    to: date(url.searchParams.get("to")),
    type: url.searchParams.get("type") || undefined,
    category: url.searchParams.get("category") || undefined,
    mode: url.searchParams.get("mode") || undefined,
    q: url.searchParams.get("q") || undefined,
  };
}

/** Income & expense list with totals and chart data, or a CSV / Excel export with ?format=. */
export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) return auth.response;
    const url = new URL(request.url);
    const viewer = viewerFrom(auth.ctx);
    const format = url.searchParams.get("format");
    if (format === "csv" || format === "xlsx") {
      const file = await exportMoney(auth.ctx.workspace.id, viewer, format, filtersFrom(url));
      const body = typeof file.body === "string" ? file.body : new Uint8Array(file.body);
      return new NextResponse(body, { headers: { "content-type": file.mime, "content-disposition": 'attachment; filename="' + file.filename + '"' } });
    }
    return NextResponse.json(await listMoney(auth.ctx.workspace.id, viewer, filtersFrom(url)));
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const auth = await requireStaff();
    if (!auth.ok) return auth.response;
    const parsed = createSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return jsonError(fieldError(parsed.error), 400);
    return NextResponse.json(await createMoney(auth.ctx.workspace.id, viewerFrom(auth.ctx), parsed.data));
  });
}
