import { inrPdf, reportPdf } from "@/lib/pdf/report-pdf";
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
  const num = (value: string) => Number(String(value ?? "").replace(/[,₹\s]/g, "")) || 0;
  const tax = document.taxes.reduce((sum, item) => sum + num(item.amount), 0);
  const total = num(document.total);
  const kpis = document.total
    ? [
        { label: "Taxable value", value: inrPdf(total - tax) },
        { label: "GST", value: inrPdf(tax) },
        { label: "Total", value: inrPdf(total) },
      ]
    : [];
  const meta = [document.number && document.number !== "—" ? "No. " + document.number : "", document.date ? "Date: " + document.date : "", document.party && document.party !== document.firm ? "Party: " + document.party : ""].filter(Boolean).join("   ");
  return reportPdf({
    firm: document.firm,
    gstin: document.gstin,
    title: document.title,
    subtitle: [document.company ? "Books: " + document.company : "", meta].filter(Boolean).join("   "),
    kpis,
    columns: [
      { label: "Description", width: 260 },
      { label: "HSN", width: 70, mono: true },
      { label: "Qty", width: 70, align: "right" },
      { label: "Amount", width: 110, align: "right" },
    ],
    rows: [
      ...document.lines.map((line) => [line.description, line.hsn || "-", line.quantity || "-", line.amount ? inrPdf(line.amount) : ""]),
      ...document.taxes.map((item) => [item.ledger, "", "", inrPdf(item.amount)]),
    ],
    totals: document.total ? ["Total", "", "", inrPdf(document.total)] : undefined,
    note: document.narration || undefined,
  });
}
