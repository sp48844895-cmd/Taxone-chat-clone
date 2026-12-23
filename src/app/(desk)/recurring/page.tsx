import { RefreshCw } from "lucide-react";

import { TallyStubScreen } from "@/components/desk/tally-stub-screen";

export default function RecurringPage() {
  return <TallyStubScreen icon={<RefreshCw size={22} />} title="Recurring" subtitle="Invoices and expenses on a schedule" />;
}