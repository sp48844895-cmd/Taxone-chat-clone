import { Suspense } from "react";

import SetPassword from "./view";

export const instant = false;

export default function SetPasswordPage() {
  return (
    <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Loading…</p>}>
      <SetPassword />
    </Suspense>
  );
}
