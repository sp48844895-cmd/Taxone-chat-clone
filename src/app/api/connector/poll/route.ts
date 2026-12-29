import { NextResponse } from "next/server";

import { handle, jsonError } from "@/server/http";
import { claimNextJob, workspaceFromConnectorToken } from "@/server/tally";

export async function POST(request: Request) {
  return handle(async () => {
    const token = bearer(request);
    const connector = await workspaceFromConnectorToken(token);
    if (!connector) {
      return jsonError("Connector token was rejected.", 401);
    }
    const readOnly = request.headers.get("x-connector-read-only") === "1";
    const job = await claimNextJob(connector.workspaceId, { readOnly });
    return NextResponse.json({ job });
  });
}

function bearer(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
}
