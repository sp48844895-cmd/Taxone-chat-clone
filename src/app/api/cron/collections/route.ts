import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { sendBotText } from "@/server/bot-reply";
import { collectionsOverview, prepareBatch } from "@/server/collections";
import { ownerClient } from "@/server/conversation";

function authorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (secret.length < 16 || given.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(secret));
}

/**
 * The scheduled collections routine. For each company with someone due a
 * reminder it prepares the list and tells the owner on WhatsApp. It never
 * sends a reminder itself: the owner still has to say "send reminders <n>".
 * Called by a timer with the CRON_SECRET; refuses everyone else.
 */
export async function POST(request: Request) {
  if (!authorised(request)) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const workspaces = await prisma.workspace.findMany({ where: { customerPhone: { not: null }, disabledAt: null }, select: { id: true } });
  let prepared = 0;
  for (const workspace of workspaces) {
    const owner = await ownerClient(workspace.id);
    if (!owner) continue;
    const overview = await collectionsOverview(owner.id);
    if (!overview.rows.some((row) => !row.skip && row.partyId)) continue;
    const batch = await prepareBatch(workspace.id, owner.id, "Weekly routine");
    if (batch.reminders.length === 0) continue;
    prepared += 1;
    await sendBotText(
      owner,
      "📨 " + batch.reminders.length + " party ko payment reminder bhejne layak hai (total ₹" + (batch.totalPaise / 100).toLocaleString("en-IN") + ").\nList dekhne ke liye: *reminders*\nBhejne ke liye: *send reminders " + batch.seq + "*\nAbhi kuch nahi bheja gaya.",
    );
  }
  return NextResponse.json({ ok: true, prepared });
}
