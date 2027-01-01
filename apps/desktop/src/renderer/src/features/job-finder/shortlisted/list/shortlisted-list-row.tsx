import { type ShortlistedRow } from "@nestor/contracts";
import { ChevronRight } from "lucide-react";
import { memo } from "react";
import { HintTip } from "@renderer/components/ui/tooltip";
import { ShortlistStatusMark } from "../job/shortlist-status-mark";
import {
  describeEmployerPacing,
  describeFit,
  Fit,
  ListRowFrame,
  type ListRowState,
} from "../../lists";
import {
  endedLabelOf,
  canApplyToJob,
  shortlistedBadge,
  LEVEL_HINT,
  LEVEL_LABEL,
} from "../../shared/resume/resume-format";
import { ApprovedSettledStatus } from "../../shared/notices/calm-status";
import { describeEmployerPacingHint } from "../../lists/job-format";

const TAB_NAMES: ReadonlySet<string> = new Set(["To review", "Approved"]);

/** One shortlisted job and its resume's state; memoized like every list row. */
export const ShortlistedListRow = memo(function ShortlistedListRow(
  props: ListRowState & {
    row: ShortlistedRow;
    onDemand?: boolean;
    sheetMode?: boolean;
    /** Just approved with Approve (A): settled in place until the person moves on. */
    approvedSettled?: boolean;
    pinnedLink?: boolean;
    onActivate: (id: number) => void;
    onToggle: (id: number, shiftKey: boolean) => void;
  },
) {
  const { row } = props;
  // The same badge the job's pane shows.
  const status = shortlistedBadge(
    {
      application: row.application,
      resume: row.resume,
      endedLabel: endedLabelOf(row),
    },
    canApplyToJob(row),
    props.onDemand,
  );
  const showStatus = !TAB_NAMES.has(status.label);
  const { statusLine, statusHint, employerBlockerLabel, shortStatus } =
    describeShortlistedRowMeta(row, showStatus, props.pinnedLink);
  const earlierScore = Boolean(row.fitStale || row.resume?.postingResult);
  const fitLabel =
    row.fitScore !== null && earlierScore
      ? "Earlier score"
      : describeFit(row.fitScore, row.stage).label;
  return (
    <ListRowFrame
      active={props.active}
      last={props.last}
      exiting={props.exiting}
      motion={props.motion}
      index={props.index}
      measureRef={props.measureRef}
      setSize={props.setSize}
      top={props.top}
      checked={props.checked}
      id={row.id}
      meta={[row.company, row.location].filter(Boolean).join(" · ")}
      nameParts={{
        badge:
          row.fitScore === null ? fitLabel : `${row.fitScore}, ${fitLabel}`,
        status: statusLine || null,
        trailing: props.approvedSettled
          ? "Approved"
          : showStatus
            ? status.label
            : employerBlockerLabel,
      }}
      onActivate={props.onActivate}
      onToggle={props.onToggle}
      badge={
        <Fit
          className="[&_[data-fit-meter]]:hidden"
          labelClassName="sr-only"
          score={row.fitScore}
          stage={row.stage}
          stale={earlierScore}
        />
      }
      title={row.title}
      metaTrailing={
        <HintTip
          content={[status.label, statusHint].filter(Boolean).join(" · ")}
        >
          <span
            className="inline-flex min-w-0 max-w-2/3 items-center gap-1.5"
            // The row's status, also when it goes unsaid because it is the
            // tab's own name: checks hold it against the job's pane.
            data-shortlist-row-status={status.label}
          >
            {props.approvedSettled ? (
              <ApprovedSettledStatus />
            ) : shortStatus ? (
              <ShortlistStatusMark label={shortStatus} tone="warning" />
            ) : showStatus ? (
              <ShortlistStatusMark label={status.label} tone={status.tone} />
            ) : null}
            {props.sheetMode ? (
              <ChevronRight
                aria-hidden="true"
                className="size-3.5 shrink-0 text-foreground-muted"
              />
            ) : null}
          </span>
        </HintTip>
      }
    />
  );
});

function describeShortlistedRowMeta(
  row: ShortlistedRow,
  showStatus: boolean,
  pinnedLink: boolean | undefined,
) {
  const blockedCount = row.employerNeedsYou?.openTaskCount ?? 0;
  const waitsOnAnswers = blockedCount
    ? `Waits on ${blockedCount.toLocaleString()} answer${blockedCount === 1 ? "" : "s"}`
    : null;
  const employerBlockerLabel = waitsOnAnswers
    ? `${waitsOnAnswers} in Needs you`
    : null;
  const level = row.resume ? LEVEL_LABEL[row.resume.level] : null;
  const pacing = !row.application ? describeEmployerPacing(row) : null;
  const linkLabel = pinnedLink ? "Opened from link" : null;
  const statusLine = [
    linkLabel,
    pacing,
    level,
    showStatus && employerBlockerLabel,
  ]
    .filter(Boolean)
    .join(" · ");
  // The whole line in words (D3) and what each part means.
  const statusHint = [
    statusLine ? `${statusLine}.` : null,
    row.resume ? LEVEL_HINT[row.resume.level] : null,
    pacing ? describeEmployerPacingHint(row) : null,
  ]
    .filter(Boolean)
    .join(" ");
  const shortStatus =
    waitsOnAnswers ??
    (pacing && row.employerPacing
      ? `Weekly limit ${row.employerPacing.used} of ${row.employerPacing.limit}`
      : null);
  return { statusLine, statusHint, employerBlockerLabel, shortStatus };
}
