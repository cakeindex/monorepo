import type { Metadata } from "next";

import { AppProviders } from "@/app/providers";
import { DashboardClient } from "@/components/dashboard/dashboard-client";

export const metadata: Metadata = {
  title: "Portfolio Dashboard · $CAKE",
  description:
    "An authenticated, read-only view of CAKE balances, governance, rewards, targets, and all five portfolio layers.",
};

export default function DashboardPage() {
  return (
    <AppProviders>
      <DashboardClient />
    </AppProviders>
  );
}
