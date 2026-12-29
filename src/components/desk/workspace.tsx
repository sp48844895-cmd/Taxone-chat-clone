"use client";

import dynamic from "next/dynamic";
import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";

import { AiUsageScreen } from "@/components/desk/ai-usage-screen";
import { BillingEmbed } from "@/components/desk/billing-embed";
import { BooksScreen } from "@/components/desk/books-screen";
import { ClientsScreen } from "@/components/desk/clients-screen";
import { CollectionsScreen } from "@/components/desk/collections-screen";
import { EntryApprovalsScreen } from "@/components/desk/entry-approvals-screen";
import { GstReturnsScreen } from "@/components/desk/gst-returns-screen";
import { InboxScreen } from "@/components/desk/inbox-screen";
import { InvoiceNewScreen } from "@/components/desk/invoice-new-screen";
import { ExpensesHub } from "@/components/desk/expenses-hub";
import { MoneyScreen } from "@/components/desk/money-screen";
import { ProductsHub } from "@/components/desk/products-hub";
import { RegistersScreen } from "@/components/desk/registers-screen";
import { SettingsScreen } from "@/components/desk/settings-screen";
import { StatementsScreen } from "@/components/desk/statements-screen";
import { TallyModule } from "@/components/desk/tally-module";
import { WhatsappSettings } from "@/components/desk/whatsapp-settings";
import { appHref, type AppModule } from "@/lib/app-route";

const ApprovalsView = dynamic(() => import("@/app/(desk)/approvals/page"), { ssr: false });
const CustomersView = dynamic(() => import("@/app/(desk)/customers/page"), { ssr: false });
const OutboxView = dynamic(() => import("@/app/(desk)/outbox/page"), { ssr: false });
const PortalView = dynamic(() => import("@/app/(desk)/portal/page"), { ssr: false });

function ModuleBody({ module: m, view }: { module: AppModule; view: string }) {
  switch (m) {
    case "books":
      return <BooksScreen />;
    case "sales":
      return (
        <BooksScreen
          presetKind="SALES"
          listModule="sales"
          title="Sales"
          subtitle="All sales vouchers and invoices recorded via WhatsApp or the desk."
        />
      );
    case "purchases":
      return (
        <BooksScreen
          presetKind="PURCHASE"
          listModule="purchases"
          title="Purchase Entry"
          subtitle="All purchase vouchers from WhatsApp and the desk — open a row for GST and ledger detail."
        />
      );
    case "expenses":
      return <ExpensesHub />;
    case "products":
      return <ProductsHub />;
    case "inbox":
      return <InboxScreen />;
    case "clients":
      return <ClientsScreen />;
    case "registers":
      return <RegistersScreen />;
    case "money":
      return <MoneyScreen />;
    case "ai":
      return <AiUsageScreen />;
    case "settings":
      return <SettingsScreen />;
    case "statements":
      return <StatementsScreen />;
    case "whatsapp":
      return <WhatsappSettings />;
    case "gst":
      return <BillingEmbed view={view || "dashboard"} className="min-h-[calc(100dvh-4rem)]" />;
    case "approvals":
      return <ApprovalsView />;
    case "entryapprovals":
      return <EntryApprovalsScreen />;
    case "tally":
      return <TallyModule />;
    case "invoice":
      return <InvoiceNewScreen />;
    case "collections":
      return <CollectionsScreen />;
    case "gstbooks":
      return <GstReturnsScreen />;
    case "customers":
      return <CustomersView />;
    case "outbox":
      return <OutboxView />;
    case "portal":
      return <PortalView />;
    default:
      return <BooksScreen />;
  }
}

function WorkspaceInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawModule = searchParams.get("m");
  const module = (rawModule || "inbox") as AppModule;
  const view = searchParams.get("v") || "dashboard";

  useEffect(() => {
    if (!rawModule) {
      router.replace(appHref("inbox"));
    }
  }, [rawModule, router]);

  return <ModuleBody module={module} view={view} />;
}

export function DeskWorkspace() {
  return (
    <Suspense fallback={<p className="grid h-full place-items-center text-sm text-[#e8c4a0]">Loading…</p>}>
      <WorkspaceInner />
    </Suspense>
  );
}