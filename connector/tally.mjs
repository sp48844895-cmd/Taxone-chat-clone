export function xmlEscape(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function listCompaniesXml() {
  return envelope("Export", "Collection", "List of Companies", "", `
    <TDL>
      <TDLMESSAGE>
        <COLLECTION NAME="List of Companies" ISMODIFY="No">
          <TYPE>Company</TYPE>
          <FETCH>Name</FETCH>
        </COLLECTION>
      </TDLMESSAGE>
    </TDL>`);
}

export function listLedgersXml(companyName) {
  return envelope("Export", "Collection", "Ledgers", companyName, `
    <TDL>
      <TDLMESSAGE>
        <COLLECTION NAME="Ledgers" ISMODIFY="No">
          <TYPE>Ledger</TYPE>
          <FETCH>Name, Parent</FETCH>
        </COLLECTION>
      </TDLMESSAGE>
    </TDL>`);
}

export function createLedgerXml(companyName, name, parent, extra = {}) {
  const gstin = extra.gstin ? `<LEDGSTREGDETAILS.LIST><GSTIN>${xmlEscape(extra.gstin)}</GSTIN>${extra.state ? `<STATE>${xmlEscape(extra.state)}</STATE>` : ""}</LEDGSTREGDETAILS.LIST>` : "";
  const duty = extra.dutyHead ? `<TAXTYPE>GST</TAXTYPE><GSTDUTYHEAD>${xmlEscape(extra.dutyHead)}</GSTDUTYHEAD>` : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>All Masters</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>${xmlEscape(companyName)}</SVCURRENTCOMPANY>
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <LEDGER NAME="${xmlEscape(name)}" ACTION="Create">
            <NAME>${xmlEscape(name)}</NAME>
            <PARENT>${xmlEscape(parent)}</PARENT>
            ${duty}
            ${gstin}
          </LEDGER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

export function createCompanyXml(name) {
  return masterEnvelope("COMPANY", name, `<PARENT></PARENT>`);
}

export function createUnitXml(companyName, name) {
  return masterEnvelope("UNIT", name, `<ISSIMPLEUNIT>Yes</ISSIMPLEUNIT>`, companyName);
}

export function createStockItemXml(companyName, item) {
  return masterEnvelope(
    "STOCKITEM",
    item.name,
    `<BASEUNITS>${xmlEscape(item.unit || "Nos")}</BASEUNITS>${item.hsn ? `<HSNCODE>${xmlEscape(item.hsn)}</HSNCODE>` : ""}`,
    companyName,
  );
}

export function createVoucherTypeXml(companyName, name) {
  return masterEnvelope("VOUCHERTYPE", name, `<PARENT>${xmlEscape(name)}</PARENT><NUMBERINGMETHOD>Manual</NUMBERINGMETHOD>`, companyName);
}

export function deleteMasterXml(companyName, item) {
  const tag = item.kind === "VOUCHER" ? "VOUCHER" : item.kind;
  const body = item.kind === "VOUCHER"
    ? `<DATE>${xmlEscape(item.date || "")}</DATE><VOUCHERNUMBER>${xmlEscape(item.name)}</VOUCHERNUMBER>`
    : `<NAME>${xmlEscape(item.name)}</NAME>`;
  return masterEnvelope(tag, item.name, body, companyName, "Delete");
}

function masterEnvelope(tag, name, inner, companyName = "", action = "Create") {
  const company = companyName
    ? `<STATICVARIABLES><SVCURRENTCOMPANY>${xmlEscape(companyName)}</SVCURRENTCOMPANY></STATICVARIABLES>`
    : "<STATICVARIABLES></STATICVARIABLES>";
  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC><REPORTNAME>All Masters</REPORTNAME>${company}</REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <${tag} NAME="${xmlEscape(name)}" ACTION="${action}">
            <NAME>${xmlEscape(name)}</NAME>
            ${inner}
          </${tag}>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

const VCH_TYPE = {
  SALES: "Sales",
  PURCHASE: "Purchase",
  PAYMENT: "Payment",
  RECEIPT: "Receipt",
  CONTRA: "Contra",
  CREDIT_NOTE: "Credit Note",
  DEBIT_NOTE: "Debit Note",
  JOURNAL: "Journal",
};

export function voucherTypeFor(kind) {
  return VCH_TYPE[kind] || "";
}

export function createVoucherXml(companyName, voucher) {
  const typeName = VCH_TYPE[voucher.kind];
  if (!typeName) {
    throw new Error(`Unsupported voucher kind ${voucher.kind}.`);
  }
  const lines = voucherLines(voucher);
  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Import Data</TALLYREQUEST>
  </HEADER>
  <BODY>
    <IMPORTDATA>
      <REQUESTDESC>
        <REPORTNAME>Vouchers</REPORTNAME>
        <STATICVARIABLES>
          <SVCURRENTCOMPANY>${xmlEscape(companyName)}</SVCURRENTCOMPANY>
        </STATICVARIABLES>
      </REQUESTDESC>
      <REQUESTDATA>
        <TALLYMESSAGE>
          <VOUCHER VCHTYPE="${typeName}" ACTION="Create">
            <DATE>${xmlEscape(voucher.date)}</DATE>
            <VOUCHERTYPENAME>${typeName}</VOUCHERTYPENAME>
            <VOUCHERNUMBER>${xmlEscape(voucher.number)}</VOUCHERNUMBER>
            <PARTYLEDGERNAME>${xmlEscape(voucher.partyLedger)}</PARTYLEDGERNAME>
            <NARRATION>${xmlEscape(voucher.narration || "")}</NARRATION>
            <PERSISTEDVIEW>${voucher.inventory ? "Invoice Voucher View" : "Accounting Voucher View"}</PERSISTEDVIEW>
            ${voucher.inventory ? inventoryEntry(voucher.inventory) : ""}
            ${lines}
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

function voucherLines(voucher) {
  // Practiq sends the exact debit and credit lines from its own ledger.
  // When present they are written as they are, so the two sets of books
  // match line for line. Older jobs without them fall back to the rules below.
  const entries = Array.isArray(voucher.entries) ? voucher.entries.filter((entry) => entry && entry.ledger && Number(entry.amount) > 0) : [];
  if (entries.length >= 2) {
    const debit = entries.filter((entry) => entry.debit).reduce((sum, entry) => sum + Math.round(Number(entry.amount) * 100), 0);
    const credit = entries.filter((entry) => !entry.debit).reduce((sum, entry) => sum + Math.round(Number(entry.amount) * 100), 0);
    if (debit !== credit) {
      throw new Error(`Voucher ${voucher.number} does not balance (debit ${debit / 100}, credit ${credit / 100}).`);
    }
    return entries.map((entry) => ledgerEntry(entry.ledger, Boolean(entry.debit), entry.amount, Boolean(entry.party))).join("");
  }
  const taxes = Array.isArray(voucher.taxes) ? voucher.taxes.filter((tax) => tax && tax.ledger && tax.amount) : [];
  if ((voucher.kind === "SALES" || voucher.kind === "PURCHASE") && taxes.length > 0) {
    const taxable = voucher.taxable || voucher.amount;
    const purchase = voucher.kind === "PURCHASE";
    const taxLines = taxes.map((tax) => ledgerEntry(tax.ledger, purchase, tax.amount, false)).join("");
    const account = ledgerEntry(voucher.accountLedger, purchase, taxable, false);
    const party = ledgerEntry(voucher.partyLedger, !purchase, voucher.amount, true);
    return `${account}${taxLines}${party}`;
  }
  const amount = voucher.amount;
  const bank = voucher.accountLedger;
  const other = voucher.partyLedger;
  switch (voucher.kind) {
    case "SALES":
      return `${ledgerEntry(bank, false, amount, false)}${ledgerEntry(other, true, amount, true)}`;
    case "PURCHASE":
      return `${ledgerEntry(bank, true, amount, false)}${ledgerEntry(other, false, amount, true)}`;
    case "RECEIPT":
      return `${ledgerEntry(bank, true, amount, true)}${ledgerEntry(other, false, amount, false)}`;
    case "PAYMENT":
      return `${ledgerEntry(other, true, amount, false)}${ledgerEntry(bank, false, amount, true)}`;
    case "CONTRA":
      if (voucher.flow === "in") {
        return `${ledgerEntry(bank, true, amount, true)}${ledgerEntry(other, false, amount, false)}`;
      }
      return `${ledgerEntry(other, true, amount, false)}${ledgerEntry(bank, false, amount, true)}`;
    default:
      throw new Error(`Unsupported voucher kind ${voucher.kind}.`);
  }
}

function inventoryEntry(item) {
  const qty = `${item.quantity} ${item.unit || "Nos"}`;
  return `<ALLINVENTORYENTRIES.LIST>
    <STOCKITEMNAME>${xmlEscape(item.name)}</STOCKITEMNAME>
    <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>
    <ACTUALQTY>${xmlEscape(qty)}</ACTUALQTY>
    <BILLEDQTY>${xmlEscape(qty)}</BILLEDQTY>
    <AMOUNT>${xmlEscape(item.amount)}</AMOUNT>
  </ALLINVENTORYENTRIES.LIST>`;
}

function ledgerEntry(name, debit, amount, party) {
  const signed = debit ? `-${amount}` : amount;
  return `<ALLLEDGERENTRIES.LIST>
    <LEDGERNAME>${xmlEscape(name)}</LEDGERNAME>
    <ISDEEMEDPOSITIVE>${debit ? "Yes" : "No"}</ISDEEMEDPOSITIVE>
    <ISPARTYLEDGER>${party ? "Yes" : "No"}</ISPARTYLEDGER>
    <AMOUNT>${signed}</AMOUNT>
  </ALLLEDGERENTRIES.LIST>`;
}

function envelope(request, type, id, companyName, extra) {
  const company = companyName
    ? `<SVCURRENTCOMPANY>${xmlEscape(companyName)}</SVCURRENTCOMPANY>`
    : "";
  return `<?xml version="1.0" encoding="UTF-8"?>
<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>${request}</TALLYREQUEST>
    <TYPE>${type}</TYPE>
    <ID>${id}</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
        ${company}
      </STATICVARIABLES>
      ${extra}
    </DESC>
  </BODY>
</ENVELOPE>`;
}

export function tagValues(xml, tag) {
  const values = [];
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, "gi");
  for (const match of xml.matchAll(pattern)) {
    values.push(decodeXml(match[1] ?? ""));
  }
  return values;
}

export function tagValue(xml, tag) {
  return tagValues(xml, tag)[0] ?? "";
}

export function parseImportResult(xml) {
  const errors = Number(tagValue(xml, "ERRORS") || "0");
  const created = Number(tagValue(xml, "CREATED") || "0");
  const altered = Number(tagValue(xml, "ALTERED") || "0");
  const lineError = tagValue(xml, "LINEERROR");
  const duplicate = /already exists|duplicate/i.test(lineError);
  return {
    ok: (errors === 0 && (created > 0 || altered > 0)) || duplicate,
    created,
    altered,
    errors,
    lineError,
    voucherId: tagValue(xml, "LASTVCHID"),
  };
}

export function parseCompanies(xml) {
  // Real Tally puts the name in the NAME attribute (<COMPANY NAME="...">) and may add aliases inside.
  const pattern = /<COMPANY\b([^>]*)>([\s\S]*?)<\/COMPANY>/gi;
  return unique([...xml.matchAll(pattern)].map((match) => {
    const fromAttr = /\bNAME="([^"]*)"/i.exec(match[1] ?? "");
    return fromAttr ? decodeXml(fromAttr[1]) : (tagValues(match[2] ?? "", "NAME")[0] ?? "");
  }));
}

export function parseLedgers(xml) {
  const pattern = /<LEDGER\b([^>]*)>([\s\S]*?)<\/LEDGER>/gi;
  return [...xml.matchAll(pattern)].map((match) => {
    const fromAttr = /\bNAME="([^"]*)"/i.exec(match[1] ?? "");
    return {
      name: (fromAttr ? decodeXml(fromAttr[1]) : tagValue(match[2] ?? "", "NAME")).trim(),
      parent: tagValue(match[2] ?? "", "PARENT").trim(),
    };
  }).filter((ledger) => ledger.name);
}


function unique(values) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function decodeXml(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => numericChar(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => numericChar(Number(dec)))
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

function numericChar(code) {
  return code < 32 && code !== 9 && code !== 10 && code !== 13 ? "" : String.fromCodePoint(code);
}

export function decodeTallyBody(bytes) {
  // ERP 9 and some TallyPrime setups answer in UTF-16 with a byte-order mark.
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  if (bytes.length >= 4 && bytes[1] === 0 && bytes[3] === 0) {
    return new TextDecoder("utf-16le").decode(bytes);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

export function isImportRequest(xml) {
  return /<TALLYREQUEST>\s*Import/i.test(xml);
}

export async function postTally(tallyUrl, xml, timeoutMs = Number(process.env.TALLY_TIMEOUT_MS || 120000)) {
  if (process.env.TALLY_READ_ONLY === "1" && isImportRequest(xml)) {
    // Read-only mode: only pull from Tally. Pushes and undos fail here before anything reaches Tally.
    throw new Error("The connector is in read-only mode (TALLY_READ_ONLY=1), so nothing was written to Tally.");
  }
  let response;
  try {
    response = await fetch(tallyUrl, {
      method: "POST",
      headers: { "content-type": "text/xml; charset=utf-8" },
      body: xml,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const reason = error instanceof Error ? (error.cause?.code || error.name || error.message) : String(error);
    throw new Error(`Tally is not reachable at ${tallyUrl} (${reason}). Check that Tally is open and its XML server port is on.`);
  }
  const text = decodeTallyBody(new Uint8Array(await response.arrayBuffer()));
  if (!response.ok) {
    throw new Error(`Tally returned HTTP ${response.status}.`);
  }
  return text;
}

export async function fetchCompanies(tallyUrl) {
  return parseCompanies(await postTally(tallyUrl, listCompaniesXml()));
}

export async function fetchLedgers(tallyUrl, companyName) {
  return parseLedgers(await postTally(tallyUrl, listLedgersXml(companyName)));
}

export async function ensureLedger(tallyUrl, companyName, name, parent, extra = {}) {
  const ledgerName = typeof name === "object" ? name.name : name;
  const ledgerParent = typeof name === "object" ? name.parent : parent;
  const details = typeof name === "object" ? name : extra;
  const result = parseImportResult(await postTally(tallyUrl, createLedgerXml(companyName, ledgerName, ledgerParent, details)));
  if (!result.ok) {
    throw new Error(result.lineError || `Tally did not create ledger ${ledgerName}.`);
  }
  return result;
}

async function ensureMaster(tallyUrl, xml, label) {
  const result = parseImportResult(await postTally(tallyUrl, xml));
  if (!result.ok) {
    throw new Error(result.lineError || `Tally did not create ${label}.`);
  }
  return result;
}

export function ensureCompany(tallyUrl, name) {
  return ensureMaster(tallyUrl, createCompanyXml(name), name);
}

export function ensureUnit(tallyUrl, companyName, name) {
  return ensureMaster(tallyUrl, createUnitXml(companyName, name), name);
}

export function ensureStockItem(tallyUrl, companyName, item) {
  return ensureMaster(tallyUrl, createStockItemXml(companyName, item), item.name);
}

export function ensureVoucherType(tallyUrl, companyName, name) {
  return ensureMaster(tallyUrl, createVoucherTypeXml(companyName, name), name);
}

export function deleteMaster(tallyUrl, companyName, item) {
  return ensureMaster(tallyUrl, deleteMasterXml(companyName, item), item.name);
}

export async function pushVoucher(tallyUrl, companyName, voucher) {
  const result = parseImportResult(await postTally(tallyUrl, createVoucherXml(companyName, voucher)));
  if (!result.ok) {
    throw new Error(result.lineError || `Tally did not create voucher ${voucher.number}.`);
  }
  return result;
}
