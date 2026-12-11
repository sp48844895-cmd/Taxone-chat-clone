import { Suspense } from "react";

import LedgerView from "./ledger-view";


export default function PartyLedgerPage() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Loading…</p>}>
      <LedgerView />
    </Suspense>
  );
}
