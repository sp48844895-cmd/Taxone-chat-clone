import { NextResponse } from "next/server";
import { z } from "zod";

import { fieldError } from "@/lib/validators";
import { handle, jsonError } from "@/server/http";
import { completeJob, workspaceFromConnectorToken } from "@/server/tally";

const schema = z.object({
  ok: z.boolean(),
  result: z.unknown().optional(),
  error: z.string().max(2000).optional(),
});

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const header = request.headers.get("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
    const connector = await workspaceFromConnectorToken(token);
    if (!connector) {
      return jsonError("Connector token was rejected.", 401);
    }
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return jsonError(fieldError(parsed.error), 400);
    }
    const { id } = await context.params;
    await completeJob(connector.workspaceId, id, parsed.data);
    return NextResponse.json({ ok: true });
  });
}
