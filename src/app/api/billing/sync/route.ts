import { NextResponse } from "next/server";

import { getAuthContext } from "@/server/auth";
import { syncWorkspaceToEasyTally } from "@/server/billing-sync";

export async function POST() {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  }
  if (auth.role === "CLIENT") {
    return NextResponse.json({ error: "Only your accountant can change this." }, { status: 403 });
  }
  try {
    const result = await syncWorkspaceToEasyTally(auth.workspace.id, auth.workspace.slug);
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Sync failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}