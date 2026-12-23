import { HardDrive } from "lucide-react";

import { TallyStubScreen } from "@/components/desk/tally-stub-screen";

export default function ControlPanelPage() {
  return (
    <TallyStubScreen
      icon={<HardDrive size={22} />}
      title="Control Panel"
      subtitle="Backup, export, and environment"
      hint="Server backups and exports are managed on AWS for this deployment. Use Reports and Books to download registers and vouchers."
    />
  );
}