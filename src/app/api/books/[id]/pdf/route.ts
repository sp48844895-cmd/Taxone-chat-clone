import { NextResponse } from "next/server";

import { taxInvoicePdf } from "@/lib/pdf/tax-invoice";
import { viewerFrom } from "@/server/access";
import { bookDetail } from "@/server/books";
import { handle, jsonError, requireAuth } from "@/server/http";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const { id } = await context.params;
    const detail = await bookDetail(auth.ctx.workspace.id, id, viewerFrom(auth.ctx));
    if (!detail.invoice) {
      return jsonError("Invoice not found.", 404);
    }
    const pdf = taxInvoicePdf(detail.invoice);
    const name = detail.invoice.number.replace(/[^A-Za-z0-9-_]/g, "_") || "invoice";
    return new NextResponse(new Uint8Array(pdf), {
      headers: { "content-type": "application/pdf", "content-disposition": "inline; filename=" + name + ".pdf" },
    });
  });
}
