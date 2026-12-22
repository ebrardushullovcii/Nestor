import { APPLICATION_STATUS_WORDS } from "@nestor/contracts";

import { HintTip } from "@renderer/components/ui/tooltip";
import { StatusBadge } from "@renderer/features/job-finder/components/status-badge";
import type { BadgeTone } from "@renderer/features/job-finder/lib/job-finder-types";
import { cn } from "@renderer/lib/cn";

export const NEEDS_APPROVAL_LABEL = "Needs approval";
export const COULD_NOT_APPLY_LABEL = APPLICATION_STATUS_WORDS.failed.label;

const NEEDS_APPROVAL_HINT =
  "Review this Aggressive draft and approve it before applying";
const COULD_NOT_APPLY_HINT =
  "Apply stopped before sending. Open the job to see why, try again, or apply by hand.";

/** A 6px status dot (S1 half-step inside a status mark). */
function Dot({ className }: { className: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("size-1.5 shrink-0 rounded-full", className)}
    />
  );
}

/**
 * One status word for a Shortlisted row or the resume header. Most keep the
 * shared `StatusBadge`; two get calmer forms (C2):
 * - "Needs approval": a 6px amber dot and a muted label, never an amber pill.
 * - "Could not apply": a 6px red dot and foreground text.
 */
export function RowStatusMark(props: {
  label: string;
  tone: BadgeTone;
  className?: string;
}) {
  const failed = props.label === COULD_NOT_APPLY_LABEL;
  if (failed || props.label === NEEDS_APPROVAL_LABEL)
    return (
      <HintTip content={failed ? COULD_NOT_APPLY_HINT : NEEDS_APPROVAL_HINT}>
        <span
          className={cn(
            "inline-flex min-w-0 items-center gap-1.5 text-xs",
            failed ? "text-foreground" : "text-foreground-soft",
            props.className,
          )}
          data-shortlist-status={failed ? "could-not-apply" : "needs-approval"}
        >
          <Dot
            className={failed ? "bg-(--destructive)" : "bg-(--warning-text)"}
          />
          <span className="truncate">{props.label}</span>
        </span>
      </HintTip>
    );
  return (
    <StatusBadge
      {...(props.className ? { className: props.className } : {})}
      tone={props.tone}
    >
      {props.label}
    </StatusBadge>
  );
}

/**
 * The row a person just approved with Approve (A): it stays where it was,
 * settled, until they move on, so J goes to the real next row.
 */
export function ApprovedSettledStatus() {
  return (
    <HintTip content="Approved. It moves to the Approved tab when you open another job.">
      <span
        className="inline-flex min-w-0 items-center gap-1.5 text-xs text-foreground-soft"
        data-shortlist-status="approved-settled"
      >
        <Dot className="bg-(--success-text)" />
        <span className="truncate">Approved ✓</span>
      </span>
    </HintTip>
  );
}
