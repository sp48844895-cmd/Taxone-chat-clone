import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { ensureLedgerCurrent } from "@/server/ledger/post";
import { ledgerHealth } from "@/server/ledger/reports";

function authorised(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (secret.length < 16 || given.length !== secret.length) return false;
  return timingSafeEqual(Buffer.from(given), Buffer.from(secret));
}

/**
 * Posts every client's vouchers to the ledger and reports whether each set
 * of books ties and which vouchers could not be posted. The same check as
 * `npm run ledger:backfill`, for a server that only has the built app.
 * It writes ledger tables only. Called with the CRON_SECRET.
 */
export async function POST(request: Request) {
  if (!authorised(request)) return NextResponse.json({ error: "Not allowed." }, { status: 401 });
  const clients = await prisma.client.findMany({ select: { id: true }, orderBy: { createdAt: "asc" } });
  const report = [];
  let unbalanced = 0;
  let unposted = 0;
  for (const client of clients) {
    const synced = await ensureLedgerCurrent(client.id);
    const health = await ledgerHealth(client.id);
    if (!health.balanced) unbalanced += 1;
    unposted += health.unposted.length;
    if (synced.vouchers || synced.moneyEntries || health.unposted.length || !health.balanced) {
      report.push({
        clientId: client.id,
        posted: synced,
        balanced: health.balanced,
        debit: (health.debitPaise / 100).toFixed(2),
        credit: (health.creditPaise / 100).toFixed(2),
        unposted: health.unposted.map((row) => ({ number: row.number, reason: row.reason })),
      });
    }
  }
  return NextResponse.json({ clients: clients.length, unbalanced, unposted, report });
}
