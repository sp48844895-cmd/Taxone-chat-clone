// Tally -> Taxone: reads the open company from Tally and sends it to Taxone in batches.
// Only Export requests are sent to Tally here.
import { baseTypeMap, fetchCompanyInfo, fetchMasters, fetchVouchers, monthRanges, ymd } from "./tally-read.mjs";

const VOUCHER_BATCH = 250;

/** Last day of the Indian financial year that contains the date (31 March). */
export function financialYearEnd(date) {
  const year = date.getUTCMonth() >= 3 ? date.getUTCFullYear() + 1 : date.getUTCFullYear();
  return year + "0331";
}

/**
 * payload: { companyName, full, afterAlterId, fromDate?, toDate? }
 * send(kind, body) posts one batch to Taxone.
 */
export async function pullBooks(tallyUrl, payload, send, log = () => {}, now = new Date()) {
  const companyName = String(payload.companyName || "");
  if (!companyName) {
    throw new Error("The pull job has no Tally company.");
  }
  const company = await fetchCompanyInfo(tallyUrl, companyName);
  const fromDate = /^\d{8}$/.test(payload.fromDate || "") ? payload.fromDate
    : /^\d{8}$/.test(company.booksFrom) ? company.booksFrom
      : /^\d{8}$/.test(company.startingFrom) ? company.startingFrom : "20000401";
  const toDate = /^\d{8}$/.test(payload.toDate || "") ? payload.toDate : financialYearEnd(now);
  const balanceTo = ymd(now) < toDate ? ymd(now) : toDate;

  const masters = await fetchMasters(tallyUrl, companyName, fromDate, balanceTo);
  await send("masters", { company, groups: masters.groups, voucherTypes: masters.voucherTypes, ledgers: masters.ledgers, stockItems: masters.stockItems, balanceDate: balanceTo });
  log("  masters: " + masters.ledgers.length + " ledgers, " + masters.groups.length + " groups, " + masters.stockItems.length + " stock items");

  const baseTypes = baseTypeMap(masters.voucherTypes);
  const afterAlterId = payload.full ? 0 : Math.max(0, Number(payload.afterAlterId) || 0);
  const ranges = payload.full || afterAlterId === 0 ? monthRanges(fromDate, toDate) : [[fromDate, toDate]];
  let voucherCount = 0;
  let maxAlterId = afterAlterId;
  for (const [from, to] of ranges) {
    const vouchers = await fetchVouchers(tallyUrl, companyName, from, to, afterAlterId, baseTypes);
    for (const voucher of vouchers) {
      maxAlterId = Math.max(maxAlterId, voucher.alterId || 0);
    }
    for (let i = 0; i < vouchers.length; i += VOUCHER_BATCH) {
      await send("vouchers", { vouchers: vouchers.slice(i, i + VOUCHER_BATCH) });
    }
    voucherCount += vouchers.length;
    if (vouchers.length > 0 && ranges.length > 1) {
      log("  " + from + "-" + to + ": " + vouchers.length + " vouchers");
    }
  }
  log("  vouchers: " + voucherCount + (payload.full || afterAlterId === 0 ? " (full)" : " changed since alter id " + afterAlterId));
  return {
    companyName,
    full: Boolean(payload.full || afterAlterId === 0),
    fromDate,
    toDate,
    maxAlterId,
    counts: { ledgers: masters.ledgers.length, groups: masters.groups.length, stockItems: masters.stockItems.length, vouchers: voucherCount },
  };
}
