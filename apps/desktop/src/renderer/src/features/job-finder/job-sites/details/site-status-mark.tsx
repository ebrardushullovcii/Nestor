import type { ReactNode } from "react";
import type { BadgeTone } from "../../shared/job-finder-types";

const DOT_COLOR = {
  active: "bg-(--info-text)",
  critical: "bg-destructive",
  muted: "bg-(--disabled-foreground)",
  neutral: "bg-foreground-muted",
  positive: "bg-(--success-text)",
  warning: "bg-(--warning-text)",
} satisfies Record<BadgeTone, string>;

export function SiteStatusMark(props: {
  tone: BadgeTone;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-foreground-soft">
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full ${DOT_COLOR[props.tone]}`}
      />
      <span className="min-w-0 wrap-anywhere">{props.children}</span>
    </span>
  );
}
