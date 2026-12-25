"use client";

import { useState } from "react";

import { cn } from "cn";
import { appHref } from "@/lib/app-route";

import { BillingEmbed } from "./billing-embed";
import { MoneyScreen } from "./money-screen";
import { DeskHeading } from "./ui-kit";

type Tab = "whatsapp" | "gst";

export function ExpensesHub() {
  const [tab, setTab] = useState<Tab>("whatsapp");

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <div className="px-4 pt-4 md:px-6">
        <DeskHeading
          title="Expenses"
          subtitle="Daily kharcha from WhatsApp (chai, fuel, rent) plus GST billing expenses — bot replies always appear in WhatsApp Inbox."
        />
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          WhatsApp pe kharcha likhne par bot confirmation bhejta hai; woh messages{" "}
          <a className="font-medium text-primary underline" href={appHref("inbox")}>
            WhatsApp Inbox
          </a>{" "}
          me dikhte hain. Yahan saved entries aur GST expense tracker dikhai deta hai.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            className={cn("nav-btn", tab === "whatsapp" && "nav-btn-active")}
            onClick={() => setTab("whatsapp")}
          >
            Kharcha (WhatsApp)
          </button>
          <button
            type="button"
            className={cn("nav-btn", tab === "gst" && "nav-btn-active")}
            onClick={() => setTab("gst")}
          >
            GST expense tracker
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        {tab === "whatsapp" ? (
          <MoneyScreen preset="EXPENSE" />
        ) : (
          <BillingEmbed view="expenses" className="min-h-[calc(100dvh-12rem)]" />
        )}
      </div>
    </div>
  );
}