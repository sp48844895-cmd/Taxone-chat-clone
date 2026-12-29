import http from "node:http";

import { tagValue, tagValues } from "./tally.mjs";

const SEED_VOUCHERS = [
  {
    company: "Sharma & Associates Books", number: "S-1", party: "Mehta Traders", date: "20260415", type: "Sales",
    entries: [{ ledger: "Mehta Traders", amount: -5900 }, { ledger: "Sales Accounts", amount: 5900 }],
    inventory: [{ item: "Cement Bag", qty: 10, unit: "Bag", rate: 590, amount: 5900, inward: false }],
  },
  {
    company: "Sharma & Associates Books", number: "R-1", party: "Mehta Traders", date: "20260502", type: "Receipt",
    entries: [{ ledger: "HDFC Bank", amount: -2000 }, { ledger: "Mehta Traders", amount: 2000 }],
    inventory: [],
  },
  {
    company: "Sharma & Associates Books", number: "P-7", party: "Kapoor Textiles", date: "20260610", type: "Purchase",
    entries: [{ ledger: "Purchase Accounts", amount: -12000 }, { ledger: "Kapoor Textiles", amount: 12000 }],
    inventory: [],
  },
];

export function createMockBooks() {
  const books = {
    alterId: 100,
    info: new Map([["Sharma & Associates Books", { booksFrom: "20260401", state: "Maharashtra", gstin: "27AAACS1234A1Z5" }]]),
    openings: new Map([["Sharma & Associates Books", new Map([["cash", -1500], ["kapoor textiles", 3000]])]]),
    partyDetails: new Map([["mehta traders", { gstin: "27AABCM1234R1ZV", state: "Maharashtra", address: ["12 MG Road", "Pune"], pincode: "411001" }]]),
    stockItems: new Map([["Sharma & Associates Books", [
      { name: "Cement Bag", parent: "Building Material", unit: "Bag", openingQty: 50, openingValue: 25000, rate: 500 },
    ]]]),
    groups: [
      ["Sundry Debtors", "Current Assets"], ["Sundry Creditors", "Current Liabilities"], ["Bank Accounts", "Current Assets"],
      ["Cash-in-Hand", "Current Assets"], ["Sales Accounts", ""], ["Purchase Accounts", ""], ["Current Assets", ""], ["Current Liabilities", ""],
    ],
    voucherTypeList: [["Sales", "Sales"], ["Purchase", "Purchase"], ["Payment", "Payment"], ["Receipt", "Receipt"], ["Contra", "Contra"], ["GST Sale", "Sales"]],
    utf16: false,
    requests: [],
    companies: new Map([
      ["Sharma & Associates Books", new Map([
        ["mehta traders", { name: "Mehta Traders", parent: "Sundry Debtors" }],
        ["sales accounts", { name: "Sales Accounts", parent: "Sales Accounts" }],
        ["purchase accounts", { name: "Purchase Accounts", parent: "Purchase Accounts" }],
        ["kapoor textiles", { name: "Kapoor Textiles", parent: "Sundry Creditors" }],
        ["hdfc bank", { name: "HDFC Bank", parent: "Bank Accounts" }],
        ["cash", { name: "Cash", parent: "Cash-in-Hand" }],
      ])],
      ["Oasis Foods Books", new Map()],
    ]),
    nextVoucherId: 1000,
    vouchers: [],
    units: new Set(["Nos"]),
    stock: new Set(),
    voucherTypes: new Set(["Sales", "Purchase", "Payment", "Receipt", "Contra"]),
  };
  for (const seed of SEED_VOUCHERS) {
    books.alterId += 1;
    books.vouchers.push({ ...seed, voucherId: String(books.alterId), guid: `mock-guid-${books.alterId}`, alterId: books.alterId });
  }
  return books;
}

function exportRequest(xml) {
  return xml.includes("<TALLYREQUEST>Export</TALLYREQUEST>") ? tagValue(xml, "ID") : "";
}

function s(tag, value, type = "String") {
  return `<${tag} TYPE="${type}">${escapeText(String(value ?? ""))}</${tag}>`;
}

function nameList(name) {
  return `<LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>${escapeText(name)}</NAME></NAME.LIST></LANGUAGENAME.LIST>`;
}

function amountText(value) {
  return Number(value).toFixed(2);
}

function inRange(date, xml) {
  const from = tagValue(xml, "SVFROMDATE") || "00000000";
  const to = tagValue(xml, "SVTODATE") || "99999999";
  return date >= from && date <= to;
}

function handleExport(id, xml, books) {
  const company = tagValue(xml, "SVCURRENTCOMPANY");
  const ledgers = books.companies.get(company);
  if (id !== "TxCompany" && !ledgers) {
    return ok("<COLLECTION></COLLECTION>");
  }
  if (id === "TxCompany") {
    const body = [...books.companies.keys()].map((name) => {
      const info = books.info.get(name) ?? {};
      return `<COMPANY NAME="${escapeAttr(name)}" RESERVEDNAME="">${s("GUID", `company-${name.length}`)}${s("BOOKSFROM", info.booksFrom || "20260401", "Date")}${s("STARTINGFROM", info.booksFrom || "20260401", "Date")}${s("STATENAME", info.state || "")}${s("GSTREGISTRATIONNUMBER", info.gstin || "")}${nameList(name)}</COMPANY>`;
    }).join("");
    return ok(`<COLLECTION>${body}</COLLECTION>`);
  }
  const vouchers = books.vouchers.filter((v) => v.company === company);
  if (id === "TxGroups") {
    const body = books.groups.map(([name, parent], index) => `<GROUP NAME="${escapeAttr(name)}" RESERVEDNAME="${escapeAttr(name)}">${s("PARENT", parent)}${s("GUID", `group-${index}`)}${s("ALTERID", index + 1, "Number")}${s("ISREVENUE", /Sales|Purchase/.test(name) ? "Yes" : "No", "Logical")}${nameList(name)}</GROUP>`).join("");
    return ok(`<COLLECTION>${body}</COLLECTION>`);
  }
  if (id === "TxVoucherTypes") {
    const body = books.voucherTypeList.map(([name, parent], index) => `<VOUCHERTYPE NAME="${escapeAttr(name)}" RESERVEDNAME="">${s("PARENT", parent)}${s("GUID", `vt-${index}`)}${nameList(name)}</VOUCHERTYPE>`).join("");
    return ok(`<COLLECTION>${body}</COLLECTION>`);
  }
  if (id === "TxLedgers") {
    const openings = books.openings.get(company) ?? new Map();
    const body = [...ledgers.values()].map((ledger) => {
      const key = ledger.name.toLowerCase();
      const opening = openings.get(key) ?? 0;
      const moved = vouchers.filter((v) => inRange(v.date, xml)).flatMap((v) => v.entries).filter((e) => e.ledger.toLowerCase() === key).reduce((sum, e) => sum + e.amount, 0);
      const party = books.partyDetails.get(key);
      const mailing = party ? `<LEDMAILINGDETAILS.LIST><ADDRESS.LIST TYPE="String">${party.address.map((line) => `<ADDRESS>${escapeText(line)}</ADDRESS>`).join("")}</ADDRESS.LIST>${s("STATE", party.state)}${s("PINCODE", party.pincode)}</LEDMAILINGDETAILS.LIST><LEDGSTREGDETAILS.LIST>${s("GSTIN", party.gstin)}</LEDGSTREGDETAILS.LIST>` : "";
      return `<LEDGER NAME="${escapeAttr(ledger.name)}" RESERVEDNAME="">${s("PARENT", ledger.parent)}${s("GUID", `ledger-${key.replace(/\W+/g, "-")}`)}${s("ALTERID", 10, "Number")}${s("OPENINGBALANCE", amountText(opening), "Amount")}${s("CLOSINGBALANCE", amountText(opening + moved), "Amount")}${mailing}${nameList(ledger.name)}</LEDGER>`;
    }).join("");
    return ok(`<COLLECTION>${body}</COLLECTION>`);
  }
  if (id === "TxStock") {
    const body = (books.stockItems.get(company) ?? []).map((item, index) => {
      const moves = vouchers.filter((v) => inRange(v.date, xml)).flatMap((v) => v.inventory).filter((e) => e.item === item.name);
      const qty = item.openingQty + moves.reduce((sum, e) => sum + (e.inward ? e.qty : -e.qty), 0);
      return `<STOCKITEM NAME="${escapeAttr(item.name)}" RESERVEDNAME="">${s("PARENT", item.parent)}${s("GUID", `stock-${index}`)}${s("ALTERID", 5, "Number")}${s("BASEUNITS", item.unit)}${s("OPENINGBALANCE", ` ${item.openingQty} ${item.unit}`, "Quantity")}${s("OPENINGVALUE", amountText(-item.openingValue), "Amount")}${s("CLOSINGBALANCE", ` ${qty} ${item.unit}`, "Quantity")}${s("CLOSINGRATE", `${amountText(item.rate)}/${item.unit}`, "Rate")}${s("CLOSINGVALUE", amountText(-qty * item.rate), "Amount")}${nameList(item.name)}</STOCKITEM>`;
    }).join("");
    return ok(`<COLLECTION>${body}</COLLECTION>`);
  }
  if (id === "TxVouchers" || id === "TxVoucherLookup") {
    const plain = xml.replaceAll("&gt;", ">").replaceAll("&quot;", '"');
    const after = Number(/\$AlterID > (\d+)/.exec(plain)?.[1] ?? 0);
    const numberFilter = /\$VoucherNumber = "([^"]*)"/.exec(plain)?.[1];
    const typeFilter = /\$VoucherTypeName = "([^"]*)"/.exec(plain)?.[1];
    const body = vouchers
      .filter((v) => inRange(v.date, xml) && v.alterId > after)
      .filter((v) => (numberFilter === undefined || v.number === numberFilter) && (typeFilter === undefined || v.type === typeFilter))
      .map((v) => {
        const entries = v.entries.map((e) => `<ALLLEDGERENTRIES.LIST>${s("LEDGERNAME", e.ledger)}${s("ISDEEMEDPOSITIVE", e.amount < 0 ? "Yes" : "No", "Logical")}${s("AMOUNT", amountText(e.amount), "Amount")}<BILLALLOCATIONS.LIST>${s("NAME", v.number)}${s("AMOUNT", amountText(e.amount), "Amount")}</BILLALLOCATIONS.LIST></ALLLEDGERENTRIES.LIST>`).join("");
        const inventory = v.inventory.map((e) => `<ALLINVENTORYENTRIES.LIST>${s("STOCKITEMNAME", e.item)}${s("ISDEEMEDPOSITIVE", e.inward ? "Yes" : "No", "Logical")}${s("RATE", `${amountText(e.rate)}/${e.unit}`, "Rate")}${s("AMOUNT", amountText(e.inward ? -e.amount : e.amount), "Amount")}${s("ACTUALQTY", ` ${e.qty} ${e.unit}`, "Quantity")}${s("BILLEDQTY", ` ${e.qty} ${e.unit}`, "Quantity")}<ACCOUNTINGALLOCATIONS.LIST>${s("LEDGERNAME", "Sales Accounts")}${s("AMOUNT", amountText(e.amount), "Amount")}</ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`).join("");
        return `<VOUCHER REMOTEID="${v.guid}" VCHTYPE="${escapeAttr(v.type)}" ACTION="Create">${s("DATE", v.date, "Date")}${s("GUID", v.guid)}${s("NARRATION", v.narration || "")}${s("VOUCHERTYPENAME", v.type)}${s("VOUCHERNUMBER", v.number)}${s("PARTYLEDGERNAME", v.party)}${s("ISCANCELLED", "No", "Logical")}${s("ISOPTIONAL", "No", "Logical")}${s("MASTERID", v.voucherId, "Number")}${s("ALTERID", v.alterId, "Number")}${inventory}${entries}</VOUCHER>`;
      }).join("");
    return ok(`<COLLECTION>${body}</COLLECTION>`);
  }
  return fail("Unsupported Tally request.");
}

export function handleTallyXml(xml, books) {
  books.requests?.push(xml.includes("Import Data") ? "import" : "export");
  const exportId = exportRequest(xml);
  if (exportId.startsWith("Tx")) {
    return handleExport(exportId, xml, books);
  }
  if (xml.includes('ACTION="Delete"')) {
    return importResult({ created: 0, altered: 1, errors: 0, lineError: "", voucherId: "" });
  }
  if (/<COMPANY[\s>]/.test(xml) && xml.includes("Import Data") && xml.includes('ACTION="Create"')) {
    const name = tagValue(xml, "NAME");
    if (!books.companies.has(name)) {
      books.companies.set(name, new Map());
      return importResult({ created: 1, altered: 0, errors: 0, lineError: "", voucherId: "" });
    }
    return importResult({ created: 0, altered: 0, errors: 1, lineError: "Company already exists", voucherId: "" });
  }
  if (/<UNIT[\s>]/.test(xml)) {
    const name = tagValue(xml, "NAME");
    if (books.units.has(name)) {
      return importResult({ created: 0, altered: 0, errors: 1, lineError: "Unit already exists", voucherId: "" });
    }
    books.units.add(name);
    return importResult({ created: 1, altered: 0, errors: 0, lineError: "", voucherId: "" });
  }
  if (/<STOCKITEM[\s>]/.test(xml)) {
    const name = tagValue(xml, "NAME");
    if (books.stock.has(name)) {
      return importResult({ created: 0, altered: 0, errors: 1, lineError: "Stock item already exists", voucherId: "" });
    }
    books.stock.add(name);
    return importResult({ created: 1, altered: 0, errors: 0, lineError: "", voucherId: "" });
  }
  if (/<VOUCHERTYPE[\s>]/.test(xml)) {
    const name = tagValue(xml, "NAME");
    if (books.voucherTypes.has(name)) {
      return importResult({ created: 0, altered: 0, errors: 1, lineError: "Voucher type already exists", voucherId: "" });
    }
    books.voucherTypes.add(name);
    return importResult({ created: 1, altered: 0, errors: 0, lineError: "", voucherId: "" });
  }
  if (xml.includes("<TALLYREQUEST>Export</TALLYREQUEST>") && xml.includes("List of Companies")) {
    const companies = [...books.companies.keys()].map((name) => `<COMPANY NAME="${escapeAttr(name)}"><NAME>${escapeText(name)}</NAME></COMPANY>`).join("");
    return ok(`<COLLECTION>${companies}</COLLECTION>`);
  }
  if (xml.includes("<TALLYREQUEST>Export</TALLYREQUEST>") && xml.includes('NAME="Ledgers"')) {
    const company = tagValue(xml, "SVCURRENTCOMPANY");
    const ledgers = books.companies.get(company);
    if (!ledgers) {
      return fail(`Company ${company} is not open in Tally.`);
    }
    const body = [...ledgers.values()].map((ledger) => `<LEDGER><NAME>${escapeText(ledger.name)}</NAME><PARENT>${escapeText(ledger.parent)}</PARENT></LEDGER>`).join("");
    return ok(`<COLLECTION>${body}</COLLECTION>`);
  }
  if (/<LEDGER[\s>]/.test(xml) && xml.includes("Import Data")) {
    const company = tagValue(xml, "SVCURRENTCOMPANY");
    const ledgers = books.companies.get(company);
    if (!ledgers) {
      return fail(`Company ${company} is not open in Tally.`);
    }
    const name = tagValue(xml, "NAME");
    const parent = tagValue(xml, "PARENT");
    const key = name.trim().toLowerCase();
    if (ledgers.has(key)) {
      return importResult({ created: 0, altered: 0, errors: 1, lineError: "Ledger already exists", voucherId: "" });
    }
    ledgers.set(key, { name: name.trim(), parent: parent.trim() });
    return importResult({ created: 1, altered: 0, errors: 0, lineError: "", voucherId: "" });
  }
  if (xml.includes("<VOUCHER") && xml.includes("Import Data")) {
    const company = tagValue(xml, "SVCURRENTCOMPANY");
    const ledgers = books.companies.get(company);
    if (!ledgers) {
      return fail(`Company ${company} is not open in Tally.`);
    }
    const party = tagValue(xml, "PARTYLEDGERNAME");
    const number = tagValue(xml, "VOUCHERNUMBER");
    const names = tagValues(xml, "LEDGERNAME");
    const missing = names.find((name) => !ledgers.has(name.trim().toLowerCase()));
    if (missing) {
      return importResult({ created: 0, altered: 0, errors: 1, lineError: `Ledger ${missing} does not exist`, voucherId: "" });
    }
    const duplicate = books.vouchers.find((item) => item.company === company && item.number === number && item.party === party);
    if (duplicate) {
      return importResult({ created: 0, altered: 0, errors: 1, lineError: "Voucher already exists", voucherId: duplicate.voucherId });
    }
    books.nextVoucherId += 1;
    books.alterId += 1;
    const voucherId = String(books.nextVoucherId);
    const entries = [...xml.matchAll(/<ALLLEDGERENTRIES\.LIST>([\s\S]*?)<\/ALLLEDGERENTRIES\.LIST>/g)].map((match) => ({
      ledger: tagValue(match[1], "LEDGERNAME"),
      amount: Number(tagValue(match[1], "AMOUNT")),
    }));
    books.vouchers.push({
      company, number, party, voucherId,
      guid: `mock-guid-${books.alterId}`, alterId: books.alterId,
      date: tagValue(xml, "DATE"), type: tagValue(xml, "VOUCHERTYPENAME"), narration: tagValue(xml, "NARRATION"),
      entries, inventory: [],
    });
    return importResult({ created: 1, altered: 0, errors: 0, lineError: "", voucherId });
  }
  return fail("Unsupported Tally request.");
}

export function startMockTally(port = 0) {
  const books = createMockBooks();
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) {
      chunks.push(chunk);
    }
    const xml = Buffer.concat(chunks).toString("utf8");
    const body = handleTallyXml(xml, books);
    if (books.utf16) {
      response.writeHead(200, { "content-type": "text/xml; charset=utf-16" });
      response.end(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(body, "utf16le")]));
      return;
    }
    response.writeHead(200, { "content-type": "text/xml; charset=utf-8" });
    response.end(body);
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        server,
        books,
        url: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

function ok(inner) {
  return `<?xml version="1.0"?><ENVELOPE><BODY><DATA>${inner}</DATA></BODY></ENVELOPE>`;
}

function fail(message) {
  return importResult({ created: 0, altered: 0, errors: 1, lineError: message, voucherId: "" });
}

function importResult({ created, altered, errors, lineError, voucherId }) {
  return `<?xml version="1.0"?><ENVELOPE><BODY><DATA><IMPORTRESULT><CREATED>${created}</CREATED><ALTERED>${altered}</ALTERED><ERRORS>${errors}</ERRORS><LINEERROR>${escapeText(lineError)}</LINEERROR><LASTVCHID>${escapeText(voucherId)}</LASTVCHID></IMPORTRESULT></DATA></BODY></ENVELOPE>`;
}

function escapeText(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeAttr(value) {
  return escapeText(value).replaceAll('"', "&quot;");
}

if (process.argv[1] && process.argv[1].endsWith("mock-tally.mjs")) {
  const port = Number(process.env.TALLY_PORT || "9000");
  const started = await startMockTally(port);
  console.log(`Mock Tally listening on ${started.url}`);
}
