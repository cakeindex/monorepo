import {
  CheckCircle2,
  CircleAlert,
  CircleDot,
  Info,
  TriangleAlert,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";

const statusConfig = {
  success: { icon: CheckCircle2, variant: "success" },
  warning: { icon: TriangleAlert, variant: "warning" },
  danger: { icon: CircleAlert, variant: "danger" },
  info: { icon: Info, variant: "info" },
  neutral: { icon: CircleDot, variant: "outline" },
} as const;

type StatusBadgeProps = {
  label: string;
  status?: keyof typeof statusConfig;
};

function StatusBadge({ label, status = "neutral" }: StatusBadgeProps) {
  const { icon: Icon, variant } = statusConfig[status];

  return (
    <Badge variant={variant}>
      <Icon aria-hidden="true" />
      {label}
    </Badge>
  );
}

export { StatusBadge, type StatusBadgeProps };
