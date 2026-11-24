import { NextResponse } from "next/server";

import { destroyCurrentSession } from "@/server/auth";
import { handle } from "@/server/http";

export async function POST() {
  return handle(async () => {
    await destroyCurrentSession();
    return NextResponse.json({ ok: true });
  });
}
