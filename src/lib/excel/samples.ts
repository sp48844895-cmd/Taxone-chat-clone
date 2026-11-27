import * as XLSX from "xlsx";

export function salesRegisterWithMergedTitle(): Buffer {
  const book = XLSX.utils.book_new();
  const cover = XLSX.utils.aoa_to_sheet([["Cover note"], ["Ignore this sheet"]]);
  const rows: (string | number | Date)[][] = [
    ["Mehta Traders — October sales"],
    [],
    ["Bill #", "Date", "Cust", "GSTN", "Value", "CGST", "SGST", "IGST", "Amt", "HSN"],
    ["INV-104", "04/10/2026", "BluePeak Logistics", "29AADCB3344H1Z6", "1,00,000.00", "9,000.00", "9,000.00", "", "1,18,000.00", "9983"],
    ["INV-118", new Date(Date.UTC(2026, 9, 18)), "R.K. Jewellers", "", 20000, 1800, 1800, 0, 23600, "7113"],
  ];
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  sheet["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 9 } }];
  XLSX.utils.book_append_sheet(book, cover, "Notes");
  XLSX.utils.book_append_sheet(book, sheet, "Sales");
  return XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

export function purchaseRegisterCsv(): string {
  return `Supplier Name,Bill No,Bill Date,GSTIN,Taxable Amt,IGST Amt,Invoice Value,HSN
Kapoor Textiles,PINV-9,09-10-2026,24AABCK7781Q1Z9,"50,000.00","9,000.00","59,000.00",5208
Oasis Foods,PINV-10,10/10/2026,07AAACO5566F1Z4,12000,2160,14160,1905`;
}

export function partyListCsv(): string {
  return `Trade Name,GST Number,City
Saraf & Sons,09AAPCS2211L1Z8,Lucknow
New Kirana,,Pune`;
}

export function gstSheetWorkbook(): Buffer {
  const book = XLSX.utils.book_new();
  const rows = [
    ["GSTR-1 working"],
    ["Invoice Number", "Invoice Date", "GSTIN/UIN of Recipient", "Trade Name", "Taxable Value", "IGST", "Total"],
    ["G1", "02.10.2026", "27AABCM1234R1ZV", "Mehta Traders", "10000", "1800", "11800"],
  ];
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "B2B");
  return XLSX.write(book, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
