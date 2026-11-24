/**
 * Phase 3 — AI mapping of sale and purchase Excel files.
 *
 * TODO: When a client sends a workbook (see Message.mediaFilename),
 * fetch it from object storage and ask a model for ledger-column mappings.
 * A person confirms the mapping before any voucher is created.
 * Phase 1 only records that the file arrived.
 */

export type ColumnMapping = {
  sourceColumn: string;
  ledgerField: "date" | "party" | "invoiceNo" | "taxable" | "gstRate" | "gstAmount" | "total";
  confidence: number;
};

export function suggestExcelMapping(messageId: string): Promise<ColumnMapping[]> {
  void messageId;
  return Promise.reject(
    new Error("AI Excel mapping is not in Phase 1. See src/lib/phase2/excel-mapping.ts."),
  );
}
