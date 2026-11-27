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

export function createLedgerXml(companyName, name, parent) {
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
          </LEDGER>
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
};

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
            <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>
            ${lines}
          </VOUCHER>
        </TALLYMESSAGE>
      </REQUESTDATA>
    </IMPORTDATA>
  </BODY>
</ENVELOPE>`;
}

function voucherLines(voucher) {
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
  const pattern = new RegExp(`<${tag}>([^<]*)</${tag}>`, "gi");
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
  return unique(blocks(xml, "COMPANY").flatMap((block) => tagValues(block, "NAME")));
}

export function parseLedgers(xml) {
  return blocks(xml, "LEDGER").map((block) => ({
    name: tagValue(block, "NAME"),
    parent: tagValue(block, "PARENT"),
  })).filter((ledger) => ledger.name);
}

function blocks(xml, tag) {
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "gi");
  return [...xml.matchAll(pattern)].map((match) => match[1] ?? "");
}

function unique(values) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

function decodeXml(value) {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&amp;", "&");
}

export async function postTally(tallyUrl, xml) {
  const response = await fetch(tallyUrl, {
    method: "POST",
    headers: { "content-type": "text/xml; charset=utf-8" },
    body: xml,
  });
  const text = await response.text();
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

export async function ensureLedger(tallyUrl, companyName, name, parent) {
  const result = parseImportResult(await postTally(tallyUrl, createLedgerXml(companyName, name, parent)));
  if (!result.ok) {
    throw new Error(result.lineError || `Tally did not create ledger ${name}.`);
  }
  return result;
}

export async function pushVoucher(tallyUrl, companyName, voucher) {
  const result = parseImportResult(await postTally(tallyUrl, createVoucherXml(companyName, voucher)));
  if (!result.ok) {
    throw new Error(result.lineError || `Tally did not create voucher ${voucher.number}.`);
  }
  return result;
}
