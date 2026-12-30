import { APPLICATION_STATUS_WORDS } from "@nestor/contracts";

import { HintTip } from "@renderer/components/ui/tooltip";
import { cn } from "@renderer/lib/cn";
import { StatusBadge } from "../shared/status-badge";
import { COULD_NOT_APPLY_LABEL, RowStatusMark } from "../shared/calm-status";
import type { BadgeTone } from "../shared/job-finder-types";
import type { describeStatus } from "./tracker-format";

/** An unconfirmed send says what to do about it on hover. */
const UNCONFIRMED = APPLICATION_STATUS_WORDS.check_send;

const STATUS_DOT: Record<BadgeTone, string> = {
  active: "bg-(--info-text)",
  critical: "bg-(--destructive)",
  muted: "bg-foreground-muted",
  neutral: "bg-foreground-muted",
  positive: "bg-(--success-text)",
  warning: "bg-(--warning-text)",
};

export function TrackerBadge(props: {
  status: ReturnType<typeof describeStatus>;
  detail?: boolean;
}) {
  const { label, tone } = props.status;
  if (label === COULD_NOT_APPLY_LABEL) {
    return <RowStatusMark label={label} tone={tone} />;
  }
  const mark = props.detail ? (
    <StatusBadge tone={tone}>{label}</StatusBadge>
  ) : (
    <span
      className="inline-flex min-w-0 max-w-full items-start gap-1.5 text-foreground-soft"
      // The hint below already explains this one; never two tooltips at once.
      title={label === UNCONFIRMED.label ? undefined : label}
    >
      <span
        aria-hidden="true"
        className="inline-flex h-lh items-center self-start"
      >
        <span
          className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOT[tone])}
        />
      </span>
      <span className="min-w-0 wrap-anywhere">
        {label.replace(" · ", "\u00a0· ")}
      </span>
    </span>
  );
  if (label !== UNCONFIRMED.label) return mark;
  return (
    <HintTip content={UNCONFIRMED.hint}>
      <span
        className="inline-flex min-w-0 rounded-(--radius-small) focus-ring"
        tabIndex={props.detail ? 0 : undefined}
      >
        {mark}
      </span>
    </HintTip>
  );
}
