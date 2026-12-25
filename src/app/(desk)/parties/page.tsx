import { redirect } from "next/navigation";

/** Purchases live in GST Billing; desk parties list is under Books. */
export default function PartiesPage() {
  redirect("/app?m=purchases");
}