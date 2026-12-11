"use client";

import { Suspense } from "react";

import { Shell } from "@/components/desk/shell";

export default function DeskLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<div className="grid h-dvh place-items-center text-sm text-muted-foreground">Loading…</div>}>
      <Shell>{children}</Shell>
    </Suspense>
  );
}
