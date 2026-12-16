import { NextResponse } from "next/server";

import { fieldError } from "@/lib/validators";
import { handle, jsonError } from "@/server/http";
import { workspaceFromConnectorToken } from "@/server/tally";
import { importSchema, importTallyBatch } from "@/server/tally-pull";

/** The connector sends what it read from Tally here, one batch at a time, during a PULL_BOOKS job. */
export async function POST(request: Request) {
  return handle(async () => {
    const header = request.headers.get("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    const connector = await workspaceFromConnectorToken(token);
    if (!connector) {
      return jsonError("Connector token was rejected.", 401);
    }
    const parsed = importSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const stored = await importTallyBatch(connector.workspaceId, parsed.data);
    return NextResponse.json({ ok: true, stored });
  });
}
