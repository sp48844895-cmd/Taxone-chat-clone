"use client";

import { useEffect, useRef } from "react";

import { cn } from "cn";

export function BillingEmbed({ view, className }: { view: string; className?: string }) {
  const synced = useRef(false);
  const src = `/easy-tally/index.html?chrome=0&view=${encodeURIComponent(view)}`;

  useEffect(() => {
    if (synced.current) return;
    synced.current = true;
    void fetch("/api/billing/sync", { method: "POST" }).catch(() => undefined);
  }, []);

  return (
    <iframe
      title="GST Billing"
      src={src}
      className={cn("h-full w-full border-0", className)}
      allow="clipboard-write"
    />
  );
}