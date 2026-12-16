// Read-only exports from Tally: company, groups, voucher types, ledgers with balances,
// stock items and vouchers. Every request here is an Export; nothing is written to Tally.
import { postTally, xmlEscape } from "./tally.mjs";

function exportEnvelope(collectionName, companyName, collectionBody, statics = {}) {
  const vars = Object.entries({ SVCURRENTCOMPANY: companyName, ...statics })
    .filter(([, value]) => value)
    .map(([key, value]) => "<" + key + ">" + xmlEscape(String(value)) + "</" + key + ">")
    .join("");
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    "<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST><TYPE>Collection</TYPE>" +
    "<ID>" + xmlEscape(collectionName) + "</ID></HEADER><BODY><DESC><STATICVARIABLES>" +
    "<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>" + vars + "</STATICVARIABLES>" +
    "<TDL><TDLMESSAGE>" + collectionBody + "</TDLMESSAGE></TDL></DESC></BODY></ENVELOPE>";
}

function collection(name, type, fetch, filter = "") {
  const filterTag = filter ? "<FILTER>TxFilter</FILTER>" : "";
  const formula = filter ? '<SYSTEM TYPE="Formulae" NAME="TxFilter">' + xmlEscape(filter) + "</SYSTEM>" : "";
  return '<COLLECTION NAME="' + xmlEscape(name) + '" ISMODIFY="No"><TYPE>' + type + "</TYPE><FETCH>" + fetch + "</FETCH>" + filterTag + "</COLLECTION>" + formula;
}

export function companyInfoXml(companyName) {
  return exportEnvelope("TxCompany", companyName, collection("TxCompany", "Company",
    "Name, GUID, BooksFrom, StartingFrom, StateName, PinCode, Email, PhoneNumber, CountryName, Address, GSTRegistrationNumber, BasicCompanyFormalName"));
}

export function groupsXml(companyName) {
  return exportEnvelope("TxGroups", companyName, collection("TxGroups", "Group", "Name, Parent, GUID, AlterID, IsRevenue"));
}

export function voucherTypesXml(companyName) {
  return exportEnvelope("TxVoucherTypes", companyName, collection("TxVoucherTypes", "VoucherType", "Name, Parent, GUID"));
}

export function ledgersFullXml(companyName, fromDate, toDate) {
  return exportEnvelope("TxLedgers", companyName, collection("TxLedgers", "Ledger",
    process.env.TALLY_LEDGER_DETAILS === "full"
      ? "Name, Parent, GUID, AlterID, OpeningBalance, ClosingBalance, PartyGSTIN, LedGSTRegDetails, LedMailingDetails, Address, LedStateName, PinCode, LedgerPhone, LedgerMobile, Email"
      // Plain fields only by default: GST and mailing sub-lists on every ledger make Tally slow on big companies.
      : "Name, Parent, GUID, AlterID, OpeningBalance, ClosingBalance, PartyGSTIN, Address, LedStateName, PinCode, LedgerPhone, LedgerMobile, Email"),
  { SVFROMDATE: fromDate, SVTODATE: toDate });
}

export function stockItemsXml(companyName, fromDate, toDate) {
  return exportEnvelope("TxStock", companyName, collection("TxStock", "StockItem",
    "Name, Parent, GUID, AlterID, BaseUnits, OpeningBalance, OpeningValue, ClosingBalance, ClosingRate, ClosingValue, HSNCode"),
  { SVFROMDATE: fromDate, SVTODATE: toDate });
}

export function vouchersXml(companyName, fromDate, toDate, afterAlterId = 0) {
  const filter = afterAlterId > 0 ? "$AlterID > " + Math.floor(afterAlterId) : "";
  return exportEnvelope("TxVouchers", companyName, collection("TxVouchers", "Voucher",
    "Date, VoucherTypeName, VoucherNumber, PartyLedgerName, Narration, GUID, MasterID, AlterID, IsCancelled, IsOptional, AllLedgerEntries, LedgerEntries, AllInventoryEntries, InventoryEntries",
    filter), { SVFROMDATE: fromDate, SVTODATE: toDate });
}

/** Looks up a voucher by type, number and date so a retried push does not create a second copy. */
export function voucherLookupXml(companyName, date, number, typeName) {
  const quote = (value) => '"' + String(value).replaceAll('"', "") + '"';
  const filter = "$VoucherNumber = " + quote(number) + " AND $VoucherTypeName = " + quote(typeName);
  return exportEnvelope("TxVoucherLookup", companyName, collection("TxVoucherLookup", "Voucher", "VoucherNumber, VoucherTypeName, MasterID, GUID", filter),
    { SVFROMDATE: date, SVTODATE: date });
}

// ---------- parsing ----------

export function decodeXml(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeChar(Number(dec)))
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

function safeChar(code) {
  // Tally sends control characters like &#4; as blank markers.
  return code < 32 && code !== 10 && code !== 13 && code !== 9 ? "" : String.fromCodePoint(code);
}

/** Inner XML of every element with this tag, attributes allowed. Same-name nesting is handled. */
export function elements(xml, tag) {
  const out = [];
  const open = new RegExp("<" + escapeRe(tag) + "(?=[\\s>/])[^>]*?(/?)>", "gi");
  let match;
  while ((match = open.exec(xml))) {
    if (match[1] === "/") {
      out.push({ attrs: match[0], inner: "" });
      continue;
    }
    const start = open.lastIndex;
    let depth = 1;
    const scan = new RegExp("<(/?)" + escapeRe(tag) + "(?=[\\s>/])[^>]*?(/?)>", "gi");
    scan.lastIndex = start;
    let end = -1;
    let inner;
    while ((inner = scan.exec(xml))) {
      if (inner[2] === "/") continue;
      depth += inner[1] === "/" ? -1 : 1;
      if (depth === 0) {
        end = inner.index;
        open.lastIndex = scan.lastIndex;
        break;
      }
    }
    if (end < 0) break;
    out.push({ attrs: match[0], inner: xml.slice(start, end) });
  }
  return out;
}

function escapeRe(value) {
  return value.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
}

/** Removes nested *.LIST blocks so a scalar read only sees this element's own fields. */
export function ownFields(xml) {
  let text = xml;
  for (let i = 0; i < 6; i += 1) {
    const next = text.replace(/<([A-Z0-9_.]+\.LIST)\b[^>]*>(?:(?!<\1\b)[\s\S])*?<\/\1>/gi, "");
    if (next === text) break;
    text = next;
  }
  return text;
}

export function field(xml, tag) {
  const match = new RegExp("<" + escapeRe(tag) + "(?:\\s[^>]*)?>([^<]*)</" + escapeRe(tag) + ">", "i").exec(xml);
  return match ? decodeXml(match[1]).trim() : "";
}

export function fields(xml, tag) {
  const pattern = new RegExp("<" + escapeRe(tag) + "(?:\\s[^>]*)?>([^<]*)</" + escapeRe(tag) + ">", "gi");
  return [...xml.matchAll(pattern)].map((m) => decodeXml(m[1]).trim()).filter(Boolean);
}

export function attr(openTag, name) {
  const match = new RegExp("\\b" + name + '="([^"]*)"', "i").exec(openTag);
  return match ? decodeXml(match[1]).trim() : "";
}

function nameOf(element) {
  return attr(element.attrs, "NAME") || field(ownFields(element.inner), "NAME") || fields(element.inner, "NAME")[0] || "";
}

/** "1,200.50" / "-500.00" / "120 Nos" / "50.00/Nos" -> number. */
export function num(value) {
  const match = /-?\(?[\d,]*\.?\d+/.exec(String(value || ""));
  if (!match) return 0;
  const n = Number(match[0].replace(/[(),]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

export function unitOfQty(value) {
  const match = /-?[\d,.]+\s*([A-Za-z][A-Za-z0-9 .]*)$/.exec(String(value || "").trim());
  return match ? match[1].trim() : "";
}

function bool(value) {
  return /^yes$/i.test(String(value || "").trim());
}

export function assertNoTallyError(xml) {
  const lineError = field(xml, "LINEERROR");
  if (lineError) throw new Error("Tally: " + lineError);
  if (/<RESPONSE>\s*Unknown Request/i.test(xml)) throw new Error("Tally did not understand the request.");
}

export function parseCompanyInfo(xml, wanted = "") {
  const all = elements(xml, "COMPANY");
  const company = all.find((el) => nameOf(el).toLowerCase() === wanted.toLowerCase()) ?? (wanted ? null : all[0]);
  if (!company) return null;
  const own = ownFields(company.inner);
  return {
    name: nameOf(company),
    guid: field(own, "GUID"),
    booksFrom: field(own, "BOOKSFROM"),
    startingFrom: field(own, "STARTINGFROM"),
    state: field(own, "STATENAME"),
    pincode: field(own, "PINCODE"),
    email: field(own, "EMAIL"),
    phone: field(own, "PHONENUMBER"),
    country: field(own, "COUNTRYNAME"),
    gstin: field(company.inner, "GSTREGISTRATIONNUMBER"),
    address: fields(company.inner, "ADDRESS").join(", "),
  };
}

export function parseGroups(xml) {
  return elements(xml, "GROUP").map((el) => {
    const own = ownFields(el.inner);
    return { name: nameOf(el), parent: field(own, "PARENT"), guid: field(own, "GUID"), alterId: num(field(own, "ALTERID")), isRevenue: bool(field(own, "ISREVENUE")) };
  }).filter((g) => g.name);
}

export function parseVoucherTypes(xml) {
  return elements(xml, "VOUCHERTYPE").map((el) => {
    const own = ownFields(el.inner);
    return { name: nameOf(el), parent: field(own, "PARENT"), guid: field(own, "GUID") };
  }).filter((v) => v.name);
}

export function parseLedgersFull(xml) {
  return elements(xml, "LEDGER").map((el) => {
    const own = ownFields(el.inner);
    const mailing = elements(el.inner, "LEDMAILINGDETAILS.LIST").at(-1)?.inner ?? "";
    const gstReg = elements(el.inner, "LEDGSTREGDETAILS.LIST").at(-1)?.inner ?? "";
    const address = fields(mailing || el.inner, "ADDRESS").join(", ");
    return {
      name: nameOf(el),
      parent: field(own, "PARENT"),
      guid: field(own, "GUID"),
      alterId: num(field(own, "ALTERID")),
      openingBalance: num(field(own, "OPENINGBALANCE")),
      closingBalance: num(field(own, "CLOSINGBALANCE")),
      gstin: field(gstReg, "GSTIN") || field(own, "PARTYGSTIN"),
      state: field(mailing, "STATE") || field(own, "LEDSTATENAME") || field(own, "STATENAME"),
      pincode: field(mailing, "PINCODE") || field(own, "PINCODE"),
      address,
      phone: field(own, "LEDGERMOBILE") || field(own, "LEDGERPHONE"),
      email: field(own, "EMAIL"),
    };
  }).filter((l) => l.name);
}

export function parseStockItems(xml) {
  return elements(xml, "STOCKITEM").map((el) => {
    const own = ownFields(el.inner);
    const closing = field(own, "CLOSINGBALANCE");
    return {
      name: nameOf(el),
      parent: field(own, "PARENT"),
      guid: field(own, "GUID"),
      alterId: num(field(own, "ALTERID")),
      unit: field(own, "BASEUNITS") || unitOfQty(closing),
      openingQty: num(field(own, "OPENINGBALANCE")),
      openingValue: num(field(own, "OPENINGVALUE")),
      closingQty: num(closing),
      closingRate: Math.abs(num(field(own, "CLOSINGRATE"))),
      closingValue: num(field(own, "CLOSINGVALUE")),
      hsn: field(el.inner, "HSNCODE"),
    };
  }).filter((s) => s.name);
}

function ledgerEntries(inner) {
  const blocks = [...elements(inner, "ALLLEDGERENTRIES.LIST"), ...elements(inner, "LEDGERENTRIES.LIST")];
  return blocks.map((el) => {
    const own = ownFields(el.inner);
    const amount = num(field(own, "AMOUNT"));
    return { ledger: field(own, "LEDGERNAME"), amount, debit: amount < 0 || (amount === 0 && bool(field(own, "ISDEEMEDPOSITIVE"))) };
  }).filter((e) => e.ledger);
}

function inventoryEntries(inner) {
  const blocks = [...elements(inner, "ALLINVENTORYENTRIES.LIST"), ...elements(inner, "INVENTORYENTRIES.LIST")];
  return blocks.map((el) => {
    const own = ownFields(el.inner);
    const qty = field(own, "BILLEDQTY") || field(own, "ACTUALQTY");
    return {
      item: field(own, "STOCKITEMNAME"),
      qty: Math.abs(num(qty)),
      unit: unitOfQty(qty),
      rate: Math.abs(num(field(own, "RATE"))),
      amount: num(field(own, "AMOUNT")),
      inward: bool(field(own, "ISDEEMEDPOSITIVE")),
    };
  }).filter((e) => e.item);
}

/** Maps a voucher type to its built-in base type (Sales, Purchase, Payment, ...) by walking parents. */
export function baseTypeMap(voucherTypes) {
  const byName = new Map(voucherTypes.map((v) => [v.name.toLowerCase(), v]));
  const map = new Map();
  for (const v of voucherTypes) {
    let current = v;
    let base = v.name;
    for (let i = 0; i < 12; i += 1) {
      if (!current.parent || current.parent.toLowerCase() === current.name.toLowerCase()) {
        base = current.name;
        break;
      }
      const parent = byName.get(current.parent.toLowerCase());
      if (!parent) {
        base = current.parent;
        break;
      }
      current = parent;
      base = current.name;
    }
    map.set(v.name.toLowerCase(), base);
  }
  return map;
}

export function parseVouchers(xml, baseTypes = new Map()) {
  return elements(xml, "VOUCHER").map((el) => {
    const own = ownFields(el.inner);
    const type = field(own, "VOUCHERTYPENAME") || attr(el.attrs, "VCHTYPE");
    const entries = ledgerEntries(el.inner);
    const inventory = inventoryEntries(el.inner);
    const debitTotal = entries.filter((e) => e.amount < 0).reduce((sum, e) => sum + Math.abs(e.amount), 0);
    const creditTotal = entries.filter((e) => e.amount > 0).reduce((sum, e) => sum + e.amount, 0);
    return {
      guid: field(own, "GUID") || attr(el.attrs, "REMOTEID"),
      masterId: field(own, "MASTERID"),
      alterId: num(field(own, "ALTERID")),
      date: field(own, "DATE"),
      type,
      baseType: baseTypes.get(type.toLowerCase()) || type,
      number: field(own, "VOUCHERNUMBER"),
      party: field(own, "PARTYLEDGERNAME"),
      narration: field(own, "NARRATION"),
      amount: Math.round(Math.max(debitTotal, creditTotal) * 100) / 100,
      cancelled: bool(field(own, "ISCANCELLED")),
      optional: bool(field(own, "ISOPTIONAL")),
      ledgerEntries: entries,
      inventoryEntries: inventory,
    };
  }).filter((v) => v.guid && v.date);
}

// ---------- fetch helpers ----------

async function exportXml(tallyUrl, xml) {
  const text = await postTally(tallyUrl, xml);
  assertNoTallyError(text);
  return text;
}

export async function fetchCompanyInfo(tallyUrl, companyName) {
  const info = parseCompanyInfo(await exportXml(tallyUrl, companyInfoXml(companyName)), companyName);
  if (!info || !info.name) {
    throw new Error("Company " + companyName + " is not open in Tally. Open it in Tally and the next sync will pick it up.");
  }
  return info;
}

export async function fetchMasters(tallyUrl, companyName, fromDate, toDate) {
  const groups = parseGroups(await exportXml(tallyUrl, groupsXml(companyName)));
  const voucherTypes = parseVoucherTypes(await exportXml(tallyUrl, voucherTypesXml(companyName)));
  const ledgers = parseLedgersFull(await exportXml(tallyUrl, ledgersFullXml(companyName, fromDate, toDate)));
  const stockItems = parseStockItems(await exportXml(tallyUrl, stockItemsXml(companyName, fromDate, toDate)));
  return { groups, voucherTypes, ledgers, stockItems };
}

export async function fetchVouchers(tallyUrl, companyName, fromDate, toDate, afterAlterId, baseTypes) {
  return parseVouchers(await exportXml(tallyUrl, vouchersXml(companyName, fromDate, toDate, afterAlterId)), baseTypes);
}

export async function findVoucher(tallyUrl, companyName, { date, number, typeName }) {
  const xml = await postTally(tallyUrl, voucherLookupXml(companyName, date, number, typeName));
  const found = elements(xml, "VOUCHER").map((el) => {
    const own = ownFields(el.inner);
    return { number: field(own, "VOUCHERNUMBER"), type: field(own, "VOUCHERTYPENAME"), masterId: field(own, "MASTERID") };
  }).find((v) => v.number === String(number) && (!v.type || v.type.toLowerCase() === typeName.toLowerCase()));
  return found ?? null;
}

// ---------- dates ----------

export function ymd(date) {
  return date.toISOString().slice(0, 10).replaceAll("-", "");
}

/** Month ranges [from, to] in YYYYMMDD between two YYYYMMDD dates, inclusive. */
export function monthRanges(fromDate, toDate) {
  const out = [];
  let y = Number(fromDate.slice(0, 4));
  let m = Number(fromDate.slice(4, 6));
  const endKey = Number(toDate.slice(0, 6));
  while (y * 100 + m <= endKey && out.length < 600) {
    const first = y + String(m).padStart(2, "0") + "01";
    const last = y + String(m).padStart(2, "0") + String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0");
    out.push([first < fromDate ? fromDate : first, last > toDate ? toDate : last]);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}
