import type { ReactNode } from "react";
import { CircleAlert } from "lucide-react";

import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

type ErrorStateProps = {
  action?: ReactNode;
  description: string;
  title?: string;
};

function ErrorState({
  action,
  description,
  title = "Something went wrong",
}: ErrorStateProps) {
  return (
    <Empty role="alert" className="border-danger/35 bg-danger-surface/35">
      <EmptyHeader>
        <EmptyMedia className="bg-danger-surface text-danger">
          <CircleAlert />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {action ? <EmptyContent>{action}</EmptyContent> : null}
    </Empty>
  );
}

export { ErrorState, type ErrorStateProps };
