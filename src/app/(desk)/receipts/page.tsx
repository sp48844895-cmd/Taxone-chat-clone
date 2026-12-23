import { Receipt } from "lucide-react";

import { TallyStubScreen } from "@/components/desk/tally-stub-screen";

export default function ReceiptsPage() {
  return (
    <TallyStubScreen
      icon={<Receipt size={22} />}
      title="Receipts"
      subtitle="Payment receipts against invoices"
      hint="Record receipts from WhatsApp or open Income & Expense for cash in/out until this screen is fully connected."
    />
  );
}