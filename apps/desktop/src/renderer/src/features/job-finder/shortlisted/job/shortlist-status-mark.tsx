import type { BadgeTone } from "../../shared/job-finder-types";
import { COULD_NOT_APPLY_LABEL, RowStatusMark } from "../../shared/notices/calm-status";

const dotClass: Record<BadgeTone, string> = {
  active: "bg-(--info-text)",
  critical: "bg-destructive",
  muted: "bg-foreground-muted",
  neutral: "bg-foreground-muted",
  positive: "bg-(--success-text)",
  warning: "bg-(--warning-text)",
};

export function ShortlistStatusMark({
  label,
  tone,
}: {
  label: string;
  tone: BadgeTone;
}) {
  if (label === COULD_NOT_APPLY_LABEL || label === "Needs approval")
    return <RowStatusMark label={label} tone={tone} />;

  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-foreground-soft">
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full ${dotClass[tone]}`}
      />
      {/* No title: a row says it whole in its own tooltip. */}
      <span className="truncate">{label}</span>
    </span>
  );
}
