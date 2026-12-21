import { HintTip } from "@renderer/components/ui/tooltip";
import { StatusBadge } from "@renderer/features/job-finder/components/status-badge";
import { COULD_NOT_APPLY_LABEL, RowStatusMark } from "@renderer/features/shortlisted/calm-status";
import { WORK_HINT, WORK_LABEL, type describeStatus } from "./tracker-format";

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
  if (label !== WORK_LABEL.uncertain) return badge;
  return (
    <HintTip content={WORK_HINT.uncertain}>
      <span className="inline-flex min-w-0 rounded-(--radius-badge) focus-ring" tabIndex={props.detail ? 0 : undefined}>
        {badge}
      </span>
    </HintTip>
  );
}
