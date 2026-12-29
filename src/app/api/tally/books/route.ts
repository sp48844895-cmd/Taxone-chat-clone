import { NextResponse } from "next/server";

import { viewerFrom } from "@/server/access";
import { handle, jsonError, requireAuth } from "@/server/http";
import { tallyBooks } from "@/server/tally-pull";

export async function GET(request: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    const params = new URL(request.url).searchParams;
    const clientId = params.get("clientId") ?? "";
    if (!clientId) {
      return jsonError("Choose a client.", 400);
    }
    const date = (value: string | null) => (value && /^\d{8}$/.test(value) ? value : undefined);
    const books = await tallyBooks(auth.ctx.workspace.id, clientId, viewerFrom(auth.ctx), {
      q: (params.get("q") ?? "").slice(0, 100),
      from: date(params.get("from")),
      to: date(params.get("to")),
    });
    return NextResponse.json(books);
  });
}
