import assert from "node:assert/strict";
import test from "node:test";

import { runJob } from "./index.mjs";
import { startMockTally } from "./mock-tally.mjs";
import { financialYearEnd, pullBooks } from "./pull.mjs";
import { baseTypeMap, monthRanges, num, ownFields, parseCompanyInfo, parseLedgersFull, parseVouchers } from "./tally-read.mjs";
import { fetchCompanies, parseCompanies, parseLedgers } from "./tally.mjs";

const COMPANY = "Sharma & Associates Books";
const NOW = new Date("2026-12-16T08:00:00Z");

async function withMock(run) {
  const tally = await startMockTally(0);
  try {
    await run(tally);
  } finally {
    await new Promise((resolve, reject) => {
      tally.server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

test("real-shaped Tally XML: names in attributes, TYPE attributes, nested lists and control characters", () => {
  const xml = '<ENVELOPE><BODY><DATA><COLLECTION><COMPANY NAME="Indrasen Sports Arena" RESERVEDNAME=""><BOOKSFROM TYPE="Date">20230401</BOOKSFROM></COMPANY></COLLECTION></DATA></BODY></ENVELOPE>';
  assert.deepEqual(parseCompanies(xml), ["Indrasen Sports Arena"]);
  assert.equal(parseCompanyInfo(xml, "Indrasen Sports Arena")?.booksFrom, "20230401");
  const ledgers = '<LEDGER NAME="Cash" RESERVEDNAME=""><PARENT TYPE="String">&#4; Primary</PARENT><OPENINGBALANCE TYPE="Amount">-1,500.00</OPENINGBALANCE><CLOSINGBALANCE TYPE="Amount">2500.50</CLOSINGBALANCE><GUID TYPE="String">g-1</GUID><LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>Cash</NAME><NAME>Rokad</NAME></NAME.LIST></LANGUAGENAME.LIST></LEDGER>';
  assert.deepEqual(parseLedgers(ledgers), [{ name: "Cash", parent: "Primary" }]);
  const full = parseLedgersFull(ledgers)[0];
  assert.equal(full.openingBalance, -1500);
  assert.equal(full.closingBalance, 2500.5);
  assert.equal(full.guid, "g-1");
  assert.equal(ownFields("<A>1</A><X.LIST><A>2</A><Y.LIST><A>3</A></Y.LIST></X.LIST>"), "<A>1</A>");
  assert.equal(num(" 120 Nos"), 120);
  assert.equal(num("50.00/Nos"), 50);
});

test("voucher parse reads ledger and inventory lines and ignores bill allocation amounts", () => {
  const xml = '<VOUCHER REMOTEID="r-1" VCHTYPE="GST Sale"><DATE TYPE="Date">20240405</DATE><GUID TYPE="String">r-1</GUID><VOUCHERTYPENAME>GST Sale</VOUCHERTYPENAME><VOUCHERNUMBER>12</VOUCHERNUMBER><PARTYLEDGERNAME>Ramesh</PARTYLEDGERNAME><MASTERID> 77</MASTERID><ALTERID> 301</ALTERID>' +
    '<ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>Bat</STOCKITEMNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><RATE>500.00/Nos</RATE><AMOUNT>1000.00</AMOUNT><ACTUALQTY> 2 Nos</ACTUALQTY><BILLEDQTY> 2 Nos</BILLEDQTY><ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>Sales</LEDGERNAME><AMOUNT>1000.00</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>' +
    '<LEDGERENTRIES.LIST><LEDGERNAME>Ramesh</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-1180.00</AMOUNT><BILLALLOCATIONS.LIST><AMOUNT>-99.00</AMOUNT></BILLALLOCATIONS.LIST></LEDGERENTRIES.LIST>' +
    '<LEDGERENTRIES.LIST><LEDGERNAME>Output GST</LEDGERNAME><AMOUNT>180.00</AMOUNT></LEDGERENTRIES.LIST></VOUCHER>';
  const base = baseTypeMap([{ name: "Sales", parent: "Sales" }, { name: "GST Sale", parent: "Sales" }]);
  const [voucher] = parseVouchers(xml, base);
  assert.equal(voucher.baseType, "Sales");
  assert.equal(voucher.masterId, "77");
  assert.equal(voucher.alterId, 301);
  assert.equal(voucher.amount, 1180);
  assert.deepEqual(voucher.ledgerEntries.map((e) => [e.ledger, e.amount, e.debit]), [["Ramesh", -1180, true], ["Output GST", 180, false]]);
  assert.deepEqual(voucher.inventoryEntries[0], { item: "Bat", qty: 2, unit: "Nos", rate: 500, amount: 1000, inward: false });
});

test("date helpers", () => {
  assert.equal(financialYearEnd(new Date("2026-12-16T00:00:00Z")), "20270331");
  assert.equal(financialYearEnd(new Date("2027-02-01T00:00:00Z")), "20270331");
  assert.deepEqual(monthRanges("20230415", "20230610"), [["20230415", "20230430"], ["20230501", "20230531"], ["20230601", "20230610"]]);
});

test("pull reads masters and vouchers in batches, then only changed vouchers by alter id", async () => {
  await withMock(async (tally) => {
    const sent = [];
    const result = await pullBooks(tally.url, { companyName: COMPANY, full: true }, async (kind, body) => { sent.push({ kind, body }); }, () => {}, NOW);
    assert.equal(result.full, true);
    assert.equal(result.fromDate, "20260401");
    assert.deepEqual(result.counts, { ledgers: 6, groups: 8, stockItems: 1, vouchers: 3 });
    const masters = sent.find((item) => item.kind === "masters").body;
    const mehta = masters.ledgers.find((ledger) => ledger.name === "Mehta Traders");
    assert.equal(mehta.closingBalance, -3900);
    assert.equal(mehta.gstin, "27AABCM1234R1ZV");
    assert.equal(mehta.address, "12 MG Road, Pune");
    assert.equal(masters.stockItems[0].closingQty, 40);
    const vouchers = sent.filter((item) => item.kind === "vouchers").flatMap((item) => item.body.vouchers);
    assert.equal(vouchers.length, 3);
    assert.ok(tally.books.requests.every((kind) => kind === "export"), "a pull never writes to Tally");

    const again = [];
    const none = await pullBooks(tally.url, { companyName: COMPANY, afterAlterId: result.maxAlterId }, async (kind, body) => { again.push({ kind, body }); }, () => {}, NOW);
    assert.equal(none.full, false);
    assert.equal(none.counts.vouchers, 0);
    assert.equal(none.maxAlterId, result.maxAlterId);
  });
});

test("push then pull: the pushed voucher comes back once, and a retried push does not post twice", async () => {
  await withMock(async (tally) => {
    const job = { id: "j1", type: "PUSH_VOUCHERS", payload: { companyName: COMPANY, vouchers: [{ id: "v1", kind: "SALES", date: "20261004", number: "INV-9", partyLedger: "Mehta Traders", accountLedger: "Sales Accounts", amount: "100.00" }] } };
    const first = await runJob(tally.url, job);
    assert.equal(first.vouchers[0].ok, true);
    const retry = await runJob(tally.url, job);
    assert.equal(retry.vouchers[0].duplicate, true);
    assert.equal(retry.vouchers[0].tallyVoucherId, first.vouchers[0].tallyVoucherId);
    assert.equal(tally.books.vouchers.filter((voucher) => voucher.number === "INV-9").length, 1);

    const sent = [];
    const pulled = await runJob(tally.url, { id: "p1", type: "PULL_BOOKS", payload: { companyName: COMPANY, afterAlterId: 103 } }, { send: async (kind, body) => { sent.push({ kind, body }); } });
    const vouchers = sent.filter((item) => item.kind === "vouchers").flatMap((item) => item.body.vouchers);
    assert.equal(pulled.counts.vouchers, 1);
    assert.equal(vouchers[0].number, "INV-9");
    assert.equal(vouchers[0].masterId, first.vouchers[0].tallyVoucherId);
    assert.equal(vouchers[0].amount, 100);
  });
});

test("read-only mode refuses every write before it reaches Tally", async () => {
  await withMock(async (tally) => {
    process.env.TALLY_READ_ONLY = "1";
    try {
      const job = { id: "j1", type: "PUSH_VOUCHERS", payload: { companyName: COMPANY, vouchers: [{ id: "v1", kind: "SALES", date: "20261004", number: "INV-77", partyLedger: "Mehta Traders", accountLedger: "Sales Accounts", amount: "10.00" }] } };
      const result = await runJob(tally.url, job);
      assert.equal(result.vouchers[0].ok, false);
      assert.match(result.vouchers[0].error, /read-only/);
      assert.ok(!tally.books.requests.includes("import"));
      const pulled = await pullBooks(tally.url, { companyName: COMPANY, full: true }, async () => {}, () => {}, NOW);
      assert.equal(pulled.counts.vouchers, 3);
    } finally {
      delete process.env.TALLY_READ_ONLY;
    }
  });
});

test("pull fails clearly when Tally is closed or the company is not open", async () => {
  await assert.rejects(() => pullBooks("http://127.0.0.1:9", { companyName: COMPANY, full: true }, async () => {}), /not reachable/);
  await withMock(async (tally) => {
    await assert.rejects(() => pullBooks(tally.url, { companyName: "Nope Books", full: true }, async () => {}), /not open in Tally/);
    tally.books.utf16 = true;
    assert.ok((await fetchCompanies(tally.url)).includes(COMPANY));
  });
});
