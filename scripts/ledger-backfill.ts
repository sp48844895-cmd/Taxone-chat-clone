/**
 * Posts every existing voucher and cash-book entry to the ledger, then
 * reports whether each set of books ties and which vouchers could not be
 * posted. Safe to run more than once: it only writes ledger tables.
 *
 *   npm run ledger:backfill            every client
 *   npm run ledger:backfill -- <id>    one client
 */
import { prisma } from "../src/lib/db";
import { ensureLedgerCurrent } from "../src/server/ledger/post";
import { ledgerHealth } from "../src/server/ledger/reports";

async function main() {
  const only = process.argv[2];
  const clients = await prisma.client.findMany({ where: only ? { id: only } : {}, select: { id: true, name: true }, orderBy: { createdAt: "asc" } });
  let unbalanced = 0;
  let unpostedTotal = 0;
  for (const client of clients) {
    const synced = await ensureLedgerCurrent(client.id, { all: true });
    const health = await ledgerHealth(client.id);
    if (!health.balanced) unbalanced += 1;
    unpostedTotal += health.unposted.length;
    console.log(
      [
        health.balanced ? "OK  " : "FAIL",
        client.id,
        JSON.stringify(client.name),
        "vouchers=" + synced.vouchers,
        "cashbook=" + synced.moneyEntries,
        "dr=" + (health.debitPaise / 100).toFixed(2),
        "cr=" + (health.creditPaise / 100).toFixed(2),
        "unposted=" + health.unposted.length,
      ].join(" "),
    );
    for (const row of health.unposted) console.log("      not posted: " + row.number + " (" + row.reason + ")");
  }
  console.log("\n" + clients.length + " client(s); " + unbalanced + " not balanced; " + unpostedTotal + " voucher(s) not posted.");
  await prisma.$disconnect();
  if (unbalanced > 0) process.exit(1);
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exit(1);
});
