import { NextResponse } from "next/server";

import { platformDashboard, workspaceDashboard } from "@/server/dashboard";
import { handle, requireAuth } from "@/server/http";

export async function GET() {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    if (auth.ctx.role === "SUPER_ADMIN") {
      return NextResponse.json({ scope: "platform", platform: await platformDashboard(), workspace: await workspaceDashboard(auth.ctx.workspace.id) });
    }
    return NextResponse.json({ scope: "workspace", workspace: await workspaceDashboard(auth.ctx.workspace.id) });
  });
}
