import { NextResponse } from "next/server";

import { toSessionView } from "@/server/auth";
import { handle, requireAuth } from "@/server/http";

export async function GET() {
  return handle(async () => {
    const auth = await requireAuth();
    if (!auth.ok) {
      return auth.response;
    }
    return NextResponse.json(toSessionView(auth.ctx));
  });
}
