"use client";

import type { ReactNode } from "react";

import { EasyTallyPageHeader } from "@/components/desk/easy-tally-page-header";

export function TallyStubScreen({
  icon,
  title,
  subtitle,
  hint,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  hint?: string;
}) {
  return (
    <div className="dashboard-container">
      <EasyTallyPageHeader icon={icon} title={title} subtitle={subtitle} />
      <div className="glass-panel" style={{ padding: "1.5rem", maxWidth: 640 }}>
        <p style={{ margin: 0, color: "var(--text-secondary)", lineHeight: 1.6 }}>
          {hint ??
            "This screen matches the Easy Tally admin layout. Wire it to your Practiq data when you are ready — your WhatsApp flows and books already capture the same transactions."}
        </p>
      </div>
    </div>
  );
}