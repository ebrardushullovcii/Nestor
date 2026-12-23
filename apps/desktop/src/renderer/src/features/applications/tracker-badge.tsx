import { APPLICATION_STATUS_WORDS } from "@nestor/contracts";

import { HintTip } from "@renderer/components/ui/tooltip";
import { StatusBadge } from "@renderer/features/job-finder/components/status-badge";
import { COULD_NOT_APPLY_LABEL, RowStatusMark } from "@renderer/features/shortlisted/calm-status";
import type { describeStatus } from "./tracker-format";

/** An unconfirmed send says what to do about it on hover. */
const UNCONFIRMED = APPLICATION_STATUS_WORDS.check_send;

export function TrackerBadge(props: {
  status: ReturnType<typeof describeStatus>;
  className?: string;
  detail?: boolean;
}) {
  const { label, tone } = props.status;
  if (label === COULD_NOT_APPLY_LABEL) {
    return <RowStatusMark label={label} tone={tone} />;
  }
  const badge = (
    <StatusBadge className={props.className ?? ""} tone={tone}>
      {label}
    </StatusBadge>
  );
  if (label !== UNCONFIRMED.label) return badge;
  return (
    <HintTip content={UNCONFIRMED.hint}>
      <span className="inline-flex min-w-0 rounded-(--radius-badge) focus-ring" tabIndex={props.detail ? 0 : undefined}>
        {badge}
      </span>
    </HintTip>
  );
}
