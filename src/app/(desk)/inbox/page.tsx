"use client";

import { Suspense } from "react";

import { InboxScreen } from "@/components/desk/inbox-screen";

export default function InboxPage() {
  return (
    <Suspense fallback={<div className="grid h-full place-items-center text-sm text-muted-foreground">Loading inbox…</div>}>
      <InboxScreen />
    </Suspense>
  );
}
