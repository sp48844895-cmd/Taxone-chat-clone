import { BookCheck } from "lucide-react";

import { displayInvoiceDate, formatInr, type InvoiceModel } from "@/lib/invoice/model";

/** The GST tax invoice in the Practiq format. Sections without data are left out. Prints on A4. */
export function InvoiceView({ invoice }: { invoice: InvoiceModel }) {
  const t = invoice.totals;
  const half = invoice.rate / 2;
  const inter = invoice.interState;
  const rs = (value: number) => "₹" + formatInr(value);
  const sellerTax = [invoice.seller.gstin ? "GSTIN: " + invoice.seller.gstin : "", invoice.seller.stateCode ? "State Code: " + invoice.seller.stateCode + (invoice.seller.stateName ? " (" + invoice.seller.stateName + ")" : "") : ""].filter(Boolean).join(" | ");
  const sellerContact = [invoice.seller.phone, invoice.seller.email].filter(Boolean).join(" | ");
  const buyerContact = [invoice.buyer.phone, invoice.buyer.email].filter(Boolean).join(" | ");
  return (
    <article className="invoice-sheet mx-auto w-full max-w-[860px] overflow-hidden rounded-xl border border-[#C0C9BE] bg-white text-[#191C19] shadow-sm print:max-w-none print:rounded-none print:border-0 print:shadow-none">
      <div className="h-1.5 bg-[#247A4B]" />
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#C0C9BE] bg-[#F2F4EE] px-8 py-2">
        <p className="font-mono text-[11px] tracking-wide text-[#404941] uppercase">Original for Recipient • Voucher: {invoice.number}</p>
        <span className="rounded-full bg-[#DCFCE7] px-2.5 py-0.5 text-[11px] font-bold text-[#14532D]">Practiq Verified Invoice</span>
      </div>
      <div className="grid gap-6 px-8 py-6">
        <header className="flex flex-wrap items-start justify-between gap-6">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid size-12 shrink-0 place-items-center rounded-lg bg-[#14532D] font-display text-xl font-bold text-white">{invoice.seller.initials}</span>
            <div className="min-w-0 text-[12px] leading-5 text-[#404941]">
              <p className="font-display text-[26px] leading-8 font-bold text-[#191C19]">{invoice.seller.name}</p>
              {invoice.seller.address ? <p>{invoice.seller.address}</p> : null}
              {sellerTax ? <p className="font-mono text-[11px]">{sellerTax}</p> : null}
              {sellerContact ? <p>{sellerContact}</p> : null}
            </div>
          </div>
          <div className="grid justify-items-end gap-2">
            <span className="rounded-md bg-[#14532D] px-3 py-1 text-[11px] font-bold tracking-[0.3px] text-white uppercase">{invoice.title}</span>
            <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 text-[12px]">
              <dt className="text-[#404941]">Invoice No.</dt><dd className="text-right font-mono font-medium">{invoice.number}</dd>
              <dt className="text-[#404941]">Invoice Date</dt><dd className="text-right font-mono">{displayInvoiceDate(invoice.date)}</dd>
              {invoice.dueDate ? <><dt className="text-[#404941]">Due Date</dt><dd className="text-right font-mono">{displayInvoiceDate(invoice.dueDate)}</dd></> : null}
              {invoice.placeOfSupply ? <><dt className="text-[#404941]">Place of Supply</dt><dd className="text-right font-bold">{invoice.placeOfSupply}</dd></> : null}
            </dl>
            {invoice.statusLabel ? <span className="rounded-full bg-[#DCFCE7] px-2.5 py-0.5 text-[11px] font-bold text-[#14532D]">{invoice.statusLabel}</span> : null}
          </div>
        </header>

        <section className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-lg border border-[#C0C9BE] bg-[#F8FAF4] p-4 text-[12px] leading-5 text-[#404941]">
            <p className="text-[11px] font-bold tracking-[0.3px] uppercase">Bill To</p>
            <p className="mt-1 text-[15px] font-bold text-[#191C19]">{invoice.buyer.name}</p>
            {invoice.buyer.address ? <p>{invoice.buyer.address}</p> : null}
            <p className="font-mono text-[11px]">{invoice.buyer.gstin ? "GSTIN: " + invoice.buyer.gstin + (invoice.buyer.stateCode ? " | State Code: " + invoice.buyer.stateCode : "") : "GSTIN: Unregistered"}</p>
            {buyerContact ? <p>{buyerContact}</p> : null}
          </div>
          {invoice.shipTo ? (
            <div className="rounded-lg border border-[#C0C9BE] bg-[#F8FAF4] p-4 text-[12px] leading-5 text-[#404941]">
              <p className="text-[11px] font-bold tracking-[0.3px] uppercase">Ship To</p>
              <p className="mt-1 whitespace-pre-line text-[13px] text-[#191C19]">{invoice.shipTo}</p>
            </div>
          ) : null}
        </section>

        <div className="overflow-x-auto rounded-lg border border-[#C0C9BE]">
          <table className="w-full min-w-[640px] text-[12px] tabular-nums">
            <thead className="bg-[#ECEFE9] text-[11px] font-bold text-[#404941]">
              <tr>
                <th className="px-3 py-2 text-left">#</th>
                <th className="px-3 py-2 text-left">Item Description &amp; HSN/SAC</th>
                <th className="px-3 py-2 text-right">Qty</th>
                <th className="px-3 py-2 text-right">Rate</th>
                <th className="px-3 py-2 text-right">Taxable</th>
                {inter ? <th className="px-3 py-2 text-right">IGST ({invoice.rate}%)</th> : <><th className="px-3 py-2 text-right">CGST ({half}%)</th><th className="px-3 py-2 text-right">SGST ({half}%)</th></>}
                <th className="px-3 py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#C0C9BE]">
              {invoice.items.map((item) => (
                <tr key={item.index}>
                  <td className="px-3 py-2.5 text-[#404941]">{item.index}</td>
                  <td className="px-3 py-2.5"><p className="font-bold">{item.description}</p>{item.hsn ? <p className="font-mono text-[11px] text-[#404941]">HSN/SAC: {item.hsn}</p> : null}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{item.quantity || "—"}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{item.rate ? formatInr(Number(item.rate)) : "—"}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{formatInr(item.taxable)}</td>
                  {inter ? <td className="px-3 py-2.5 text-right font-mono">{formatInr(item.igst)}</td> : <><td className="px-3 py-2.5 text-right font-mono">{formatInr(item.cgst)}</td><td className="px-3 py-2.5 text-right font-mono">{formatInr(item.sgst)}</td></>}
                  <td className="px-3 py-2.5 text-right font-mono font-bold">{formatInr(item.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="bg-[#F2F4EE] font-bold">
              <tr>
                <td className="px-3 py-2" colSpan={4}>Total</td>
                <td className="px-3 py-2 text-right font-mono">{formatInr(t.taxable)}</td>
                {inter ? <td className="px-3 py-2 text-right font-mono">{formatInr(t.igst)}</td> : <><td className="px-3 py-2 text-right font-mono">{formatInr(t.cgst)}</td><td className="px-3 py-2 text-right font-mono">{formatInr(t.sgst)}</td></>}
                <td className="px-3 py-2 text-right font-mono">{formatInr(t.taxable + t.cgst + t.sgst + t.igst)}</td>
              </tr>
            </tfoot>
          </table>
        </div>

        <section className="grid gap-4 md:grid-cols-12">
          <div className="space-y-3 md:col-span-7">
            <div className="rounded-lg border border-[#C0C9BE] p-4">
              <p className="text-[11px] font-bold tracking-[0.3px] text-[#404941] uppercase">Amount in words</p>
              <p className="mt-1 font-display text-[17px] font-bold">{invoice.amountInWords}</p>
            </div>
            {invoice.bank ? (
              <div className="flex flex-wrap items-start gap-4 rounded-lg border border-[#C0C9BE] p-4">
                <div className="min-w-0 flex-1 text-[12px] leading-5">
                  <p className="text-[11px] font-bold tracking-[0.3px] text-[#404941] uppercase">Bank &amp; Payment Details</p>
                  <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-4">
                    {invoice.bank.bankName ? <><dt className="text-[#404941]">Bank</dt><dd className="font-bold">{invoice.bank.bankName}</dd></> : null}
                    {invoice.bank.bankAccount ? <><dt className="text-[#404941]">A/c No.</dt><dd className="font-mono">{invoice.bank.bankAccount}</dd></> : null}
                    {invoice.bank.bankIfsc ? <><dt className="text-[#404941]">IFSC</dt><dd className="font-mono">{invoice.bank.bankIfsc}</dd></> : null}
                    {invoice.bank.upiId ? <><dt className="text-[#404941]">UPI ID</dt><dd className="font-mono">{invoice.bank.upiId}</dd></> : null}
                  </dl>
                </div>
                {invoice.upiQr ? (
                  <div className="grid justify-items-center gap-1">
                    <Qr modules={invoice.upiQr} />
                    <span className="text-[10px] text-[#404941]">Scan to pay via UPI</span>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="space-y-4 md:col-span-5">
            <div className="space-y-2 rounded-lg border border-[#C0C9BE] bg-[#F2F4EE] p-4 text-[12px] tabular-nums">
              <Row label="Taxable Value" value={rs(t.taxable)} />
              {inter ? <Row label={"IGST @ " + invoice.rate + "%"} value={rs(t.igst)} /> : invoice.rate > 0 ? <><Row label={"CGST @ " + half + "%"} value={rs(t.cgst)} /><Row label={"SGST @ " + half + "%"} value={rs(t.sgst)} /></> : null}
              <Row label="Round Off" value={rs(t.roundOff)} />
              <div className="flex items-baseline justify-between border-t border-[#C0C9BE] pt-2">
                <span className="text-[14px] font-bold">Grand Total</span>
                <span className="font-display text-[26px] font-bold text-[#247A4B]">{rs(t.grand)}</span>
              </div>
              {invoice.paid ? (
                <>
                  <Row label={invoice.paid.label + " (advance / payment)"} value={rs(invoice.paid.amount)} />
                  <div className="flex items-baseline justify-between font-bold">
                    <span className="text-[13px]">Balance Due</span>
                    <span className="text-[15px]">{rs(invoice.paid.balance)}</span>
                  </div>
                </>
              ) : null}
            </div>
            <div className="space-y-5 rounded-lg border border-[#C0C9BE] p-3.5 text-right">
              <p className="text-[12px] text-[#404941]">For <span className="font-bold text-[#191C19]">{invoice.seller.name}</span></p>
              <p className="border-t border-dashed border-[#C0C9BE] pt-2 text-[11px] font-bold tracking-wider text-[#404941] uppercase">Authorised Signatory</p>
            </div>
          </div>
        </section>

        <section className="flex flex-wrap items-center justify-between gap-4 border-t border-[#C0C9BE] pt-2 text-[12px] text-[#404941]">
          <p>This is a computer-generated invoice.</p>
          <p className="font-mono text-[11px]">E. &amp; O.E.</p>
        </section>
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-4 border-t border-[#C0C9BE] bg-[#ECEFE9] px-8 py-3">
        <div className="flex items-center gap-2.5">
          <span className="grid size-6 place-items-center rounded-md bg-[#247A4B] text-white"><BookCheck className="size-3.5" /></span>
          <span className="font-display text-[16px] font-bold">Practiq</span>
          <span className="text-[12px] text-[#404941]">• WhatsApp-first Accounting &amp; Tally Sync</span>
        </div>
        {invoice.generatedFromWhatsapp ? <span className="font-mono text-[11px] text-[#404941]">Generated from WhatsApp chat</span> : null}
      </footer>
    </article>
  );
}

function Qr({ modules }: { modules: boolean[][] }) {
  const size = modules.length;
  const quiet = 2;
  return (
    <svg viewBox={"0 0 " + (size + quiet * 2) + " " + (size + quiet * 2)} className="size-24 rounded border border-[#C0C9BE] bg-white" shapeRendering="crispEdges" role="img" aria-label="UPI payment QR code">
      {modules.flatMap((row, y) => row.map((dark, x) => (dark ? <rect key={x + "-" + y} x={x + quiet} y={y + quiet} width={1} height={1} fill="#191C19" /> : null)))}
    </svg>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between text-[#404941]">
      <span>{label}</span>
      <span className="font-mono font-medium text-[#191C19]">{value}</span>
    </div>
  );
}
