"use client";

import { useState } from "react";

import { cn } from "cn";

import { BillingEmbed } from "./billing-embed";
import { StockScreen } from "./stock-screen";
import { DeskHeading } from "./ui-kit";

type Tab = "stock" | "catalog";

export function ProductsHub() {
  const [tab, setTab] = useState<Tab>("stock");

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="px-4 pt-4 md:px-6">
        <DeskHeading
          title="Products & stock"
          subtitle="Desk stock from WhatsApp and books, plus your GST billing product catalogue — one place for quantities and rates."
        />
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className={cn("nav-btn", tab === "stock" && "nav-btn-active")}
            onClick={() => setTab("stock")}
          >
            Stock &amp; items (desk)
          </button>
          <button
            type="button"
            className={cn("nav-btn", tab === "catalog" && "nav-btn-active")}
            onClick={() => setTab("catalog")}
          >
            Billing products (GST)
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {tab === "stock" ? <StockScreen /> : <BillingEmbed view="inventory" className="min-h-[calc(100dvh-12rem)]" />}
      </div>
    </div>
  );
}