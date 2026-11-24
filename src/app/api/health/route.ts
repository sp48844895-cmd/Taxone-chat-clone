import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { whatsappMode } from "@/lib/whatsapp/send";

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json({ ok: true, mode: whatsappMode() });
  } catch (error) {
    unstable_rethrow(error);
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
