"use client";

import { useSession } from "@/components/desk/shell";
import { TallyScreen } from "@/components/desk/tally-screen";
import { Suspense } from "react";

export default function TallyPage() {
  const session = useSession();
  return (
    <Suspense fallback={<div className="grid h-full place-items-center text-sm text-muted-foreground">Loading Tally…</div>}>
      <TallyScreen role={session.user.role} />
    </Suspense>
  );
}
