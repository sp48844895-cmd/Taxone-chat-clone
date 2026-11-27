import http from "node:http";

import { tagValue, tagValues } from "./tally.mjs";

export function createMockBooks() {
  return {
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
}

export function handleTallyXml(xml, books) {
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
    const voucherId = String(books.nextVoucherId);
    books.vouchers.push({ company, number, party, voucherId });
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
