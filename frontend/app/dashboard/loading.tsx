import { PortfolioDashboard } from "@/components/dashboard/portfolio-dashboard";

export default function DashboardLoading() {
  return <PortfolioDashboard state={{ kind: "loading" }} />;
}
