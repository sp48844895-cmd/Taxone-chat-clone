import { redirect } from "next/navigation";

import { appHref } from "@/lib/app-route";

/** @deprecated Use `/app?m=gst` — kept for old links. */
export function redirectToEasyTally(view?: string): never {
  redirect(appHref("gst", view && view !== "dashboard" ? view : "dashboard"));
}