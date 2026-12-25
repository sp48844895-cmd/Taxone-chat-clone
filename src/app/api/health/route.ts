import { readFileSync } from "node:fs";
import { join } from "node:path";

import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { whatsappMode } from "@/lib/whatsapp/send";

function readBuildId(): string | null {
  try {
    return readFileSync(join(process.cwd(), ".next", "BUILD_ID"), "utf8").trim();
  } catch {
    return null;
  }
}

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    const buildId = readBuildId();
    return NextResponse.json({ ok: true, mode: whatsappMode(), ...(buildId ? { buildId } : {}) });
  } catch (error) {
    unstable_rethrow(error);
    return NextResponse.json({ ok: false }, { status: 503 });
  }
}
