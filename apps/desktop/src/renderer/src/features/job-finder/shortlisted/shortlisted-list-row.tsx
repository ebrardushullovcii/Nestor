import { type ShortlistedRow } from "@nestor/contracts";
import { ChevronRight } from "lucide-react";
import { memo } from "react";
import { FitText } from "@renderer/components/ui/fit-text";
import { HintTip } from "@renderer/components/ui/tooltip";
import { StatusBadge } from "../shared/status-badge";
import {
  describeEmployerPacing,
  describeFit,
  Fit,
  ListRowFrame,
  type ListRowState,
} from "../lists";
import {
  endedLabelOf,
  canApplyToJob,
  shortlistedBadge,
  LEVEL_HINT,
  LEVEL_LABEL,
} from "../shared/resume-format";
import { ApprovedSettledStatus, RowStatusMark } from "../shared/calm-status";
import { describeEmployerPacingHint } from "../lists/job-format";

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
  const { statusLine, statusCandidates, statusHint, employerBlockerLabel } =
    describeShortlistedRowMeta(row, status, showStatus, props.pinnedLink);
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
      // The score leads the third line, so the title has the whole first.
      status={
        <span className="flex min-w-0 items-center gap-1.5">
          <Fit
            labelClassName="sr-only @[22rem]/row:not-sr-only"
            score={row.fitScore}
            stage={row.stage}
            stale={earlierScore}
          />
          {statusLine ? (
            <>
              <span
                aria-hidden="true"
                className="shrink-0 [&:has(+[data-fit-none])]:invisible [&:has(+_*_[data-fit-none])]:invisible"
              >
                ·
              </span>
              <HintTip content={statusHint}>
                <span className="flex min-w-0 flex-1">
                  <FitText
                    boxClassName="min-w-0 flex-1"
                    candidates={statusCandidates}
                    title={null}
                  />
                </span>
              </HintTip>
            </>
          ) : null}
        </span>
      }
      title={row.title}
      trailing={
        <span
          className="inline-flex min-w-0 items-center gap-1.5"
          // The row's status, also when it goes unsaid because it is the
          // tab's own name: checks hold it against the job's pane.
          data-shortlist-row-status={status.label}
        >
          {props.approvedSettled ? (
            <ApprovedSettledStatus />
          ) : showStatus ? (
            status.label === "Posting unverified" ? (
              <span className="truncate text-xs text-foreground-muted">
                {status.label}
              </span>
            ) : (
              <RowStatusMark label={status.label} tone={status.tone} />
            )
          ) : employerBlockerLabel ? (
            <StatusBadge tone="warning">{employerBlockerLabel}</StatusBadge>
          ) : null}
          {props.sheetMode ? (
            <ChevronRight
              aria-hidden="true"
              className="size-3.5 shrink-0 text-foreground-muted"
            />
          ) : null}
        </span>
      }
    />
  );
});

function describeShortlistedRowMeta(
  row: ShortlistedRow,
  status: ReturnType<typeof shortlistedBadge>,
  showStatus: boolean,
  pinnedLink: boolean | undefined,
) {
  const { employerBlockerLabel, employerBlockerShort, employerBlockerCompact } =
    employerLabels(row);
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
  const statusCandidates = [
    ...new Set(
      [
        statusLine,
        ...(linkLabel ? [linkLabel] : []),
        ...compactEmployerLabels({
          level,
          showStatus,
          employerBlockerLabel,
          employerBlockerShort,
          employerBlockerCompact,
        }),
        // Narrower, the resume's level stays and the employer's weekly limit
        // says itself in words ("1 of 3 weekly limit"), never a bare "1/3".
        ...(level && pacing && row.employerPacing
          ? [
              `${level} · ${row.employerPacing.used} of ${row.employerPacing.limit} weekly limit`,
            ]
          : []),
        ...(level ? [level] : []),
        ...(!level && pacing && row.employerPacing
          ? [
              pacing,
              `${row.employerPacing.used} of ${row.employerPacing.limit} weekly limit`,
            ]
          : []),
      ].filter(Boolean),
    ),
  ];
  // The whole line in words (D3) and what each part means.
  const statusHint = [
    statusLine ? `${statusLine}.` : null,
    row.resume ? LEVEL_HINT[row.resume.level] : null,
    pacing ? describeEmployerPacingHint(row) : null,
  ]
    .filter(Boolean)
    .join(" ");
  return { statusLine, statusCandidates, statusHint, employerBlockerLabel };
}

function employerLabels(row: ShortlistedRow) {
  const employerBlockerLabel = row.employerNeedsYou
    ? row.employerNeedsYou.openTaskCount === 1
      ? "1 Needs you item"
      : `${row.employerNeedsYou.openTaskCount.toLocaleString()} Needs you items`
    : null;
  const employerBlockerShort = row.employerNeedsYou
    ? `${row.employerNeedsYou.openTaskCount.toLocaleString()} Needs you`
    : null;
  const employerBlockerCompact = row.employerNeedsYou
    ? `${row.employerNeedsYou.openTaskCount.toLocaleString()} blocked`
    : null;
  return { employerBlockerLabel, employerBlockerShort, employerBlockerCompact };
}

function compactEmployerLabels({
  level,
  showStatus,
  employerBlockerLabel,
  employerBlockerShort,
  employerBlockerCompact,
}: ReturnType<typeof employerLabels> & {
  level: string | null;
  showStatus: boolean;
}) {
  if (!showStatus) return [];
  return [
    // Keep the actionable Needs-you count visible even on narrow 264px lists
    // where the full "Aggressive · 6 Needs you items" would drop to "Aggressive".
    ...(level && employerBlockerLabel
      ? [`${level} · ${employerBlockerLabel}`]
      : []),
    ...(level && employerBlockerShort
      ? [`${level} · ${employerBlockerShort}`]
      : []),
    ...(employerBlockerShort ? [employerBlockerShort] : []),
    ...(employerBlockerCompact ? [employerBlockerCompact] : []),
  ];
}
