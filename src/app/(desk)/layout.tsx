"use client";

import { Shell } from "@/components/desk/shell";

export default function DeskLayout({ children }: { children: React.ReactNode }) {
  return <Shell>{children}</Shell>;
}
