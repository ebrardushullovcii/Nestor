import type { ReactNode } from "react";
import { cn } from "@renderer/lib/cn";
import type { BadgeTone } from "../../shared/job-finder-types";

const dotColors: Record<BadgeTone, string> = {
  active: "bg-(--info-text)",
  critical: "bg-destructive",
  muted: "bg-foreground-muted",
  neutral: "bg-foreground-muted",
  positive: "bg-(--success-text)",
  warning: "bg-(--warning-text)",
};

export function ProfileStatusText({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: BadgeTone;
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 text-xs leading-4 text-foreground-soft">
      <span
        aria-hidden="true"
        className={cn("size-1.5 shrink-0 rounded-full", dotColors[tone])}
      />
      <span className="min-w-0">{children}</span>
    </span>
  );
}
