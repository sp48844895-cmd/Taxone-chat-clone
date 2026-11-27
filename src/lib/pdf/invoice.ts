export type InvoiceLine = {
  description: string;
  hsn: string;
  quantity: string;
  amount: string;
};

export type InvoiceDocument = {
  firm: string;
  company: string;
  title: string;
  number: string;
  date: string;
  party: string;
  gstin: string;
  lines: InvoiceLine[];
  taxes: { ledger: string; amount: string }[];
  total: string;
  narration: string;
};

export function invoicePdf(document: InvoiceDocument): Buffer {
  const lines = [
    document.firm,
    document.company ? `Books: ${document.company}` : "",
    "",
    document.title,
    `Invoice No: ${document.number}`,
    `Date: ${document.date}`,
    `Party: ${document.party}`,
    document.gstin ? `GSTIN: ${document.gstin}` : "",
    "",
    "Description | HSN | Qty | Amount",
    ...document.lines.map((line) => `${line.description} | ${line.hsn || "-"} | ${line.quantity || "-"} | ${line.amount}`),
    ...document.taxes.map((tax) => `${tax.ledger} |  |  | ${tax.amount}`),
    `Total |  |  | ${document.total}`,
    document.narration ? "" : "",
    document.narration ? document.narration : "",
  ].filter((line, index, all) => line.length > 0 || all[index - 1] !== "");
  return textPdf(lines.slice(0, 42));
}

function textPdf(rows: string[]): Buffer {
  const commands = ["BT", "/F1 11 Tf", "48 780 Td", "14 TL"];
  rows.forEach((row, index) => {
    if (index > 0) {
      commands.push("T*");
    }
    commands.push(`(${escapePdf(pdfSafe(row))}) Tj`);
  });
  commands.push("ET");
  const stream = commands.join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n`;
  body += "0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) {
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body);
}

function pdfSafe(value: string): string {
  return value.replace(/[^\x20-\x7E]/g, " ").slice(0, 110);
}

function escapePdf(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}
