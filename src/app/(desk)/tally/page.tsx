"use client";

import { Suspense } from "react";

import { TallyModule } from "@/components/desk/tally-module";

export default function TallyPage() {
  return (
    <Suspense fallback={<div className="grid h-full place-items-center text-sm text-muted-foreground">Loading Tally…</div>}>
      <TallyModule />
    </Suspense>
  );
}
