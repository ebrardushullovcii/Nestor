import { type TrackerRow } from "@nestor/contracts";
import { dayName } from "@renderer/lib/day-names";
import { memo } from "react";
import { Button } from "@renderer/components/ui/button";
import { SelectableRow } from "@renderer/components/ui/selectable-row";
import { TrackerBadge } from "../../application-detail/tracking/tracker-badge";
import {
  LIST_ROW_SELECT_PAD_CLASS,
  ListRowCheck,
  listRowPlacement,
  useListDetailRegionId,
  useRowPress,
  type ListRowState,
} from "../../lists";
import { cn } from "@renderer/lib/cn";
import {
  describeSince,
  describeDue,
  describeNext,
  describeStatus,
  formatDay,
} from "../../application-detail/tracking/tracker-format";
import type { Column, Density } from "./application-view-preferences";

import { applicationRowGridClassName } from "./application-row-columns";

/**
 * One application as a row of the columns the person chose. Memoized, so a
 * key press re-renders only the rows whose state changed.
 */
export const ApplicationRow = memo(function ApplicationRow(
  props: ListRowState & {
    row: TrackerRow;
    columns: readonly Column[];
    density: Density;
    onActivate: (id: number) => void;
    onToggle: (id: number, shiftKey: boolean) => void;
    onQuickMarkNoReply?: ((id: number) => void) | undefined;
    quickActionBusy?: boolean;
  },
) {
  const { row } = props;
  const detailId = useListDetailRegionId();
  const shows = (column: Column) => props.columns.includes(column);
  const {
    status,
    statusText,
    tags,
    stage,
    timing,
    next,
    narrowNext,
    nextStatus,
    overdue,
    timingNext,
  } = applicationRowContent(row, shows);
  const press = useRowPress(row.id, props.onActivate, props.onToggle);
  const hasQuickNoReply = Boolean(props.onQuickMarkNoReply);
  return (
    <li
      className="@container/approw relative min-w-0"
      data-index={props.index}
      data-list-row-id={row.id}
      ref={props.measureRef}
      {...listRowPlacement(props)}
    >
      <ListRowCheck
        align="center"
        checked={props.checked}
        id={row.id}
        label={`${row.company}, ${row.title}`}
        onToggle={props.onToggle}
      />
      <SelectableRow
        aria-controls={detailId}
        // Named from its data, the same at every width: the narrow row
        // folds its next step into the status column.
        aria-label={[
          row.title,
          row.company,
          tags,
          shows("status") ? status.label : null,
          shows("since") ? describeSince(row) : null,
          next?.text,
        ]
          .filter(Boolean)
          .join(", ")}
        className={cn(
          applicationRowGridClassName(stage, timing),
          LIST_ROW_SELECT_PAD_CLASS,
          hasQuickNoReply && "pr-32",
          props.density === "compact" ? "py-1.5" : "py-3",
        )}
        onClick={press.onClick}
        onMouseDown={press.onMouseDown}
        selected={props.active}
        checked={props.checked}
        tabIndex={props.active ? 0 : -1}
      >
        <span className="grid min-w-0">
          <span
            className="line-clamp-2 text-(length:--text-item) font-semibold"
            title={row.title}
          >
            {row.title}
          </span>
          <span
            className="truncate text-(length:--text-small) text-foreground-soft"
            title={row.company}
          >
            {row.company}
          </span>
          {tags ? (
            <span
              className="truncate text-xs text-foreground-muted"
              title={tags}
            >
              {tags}
            </span>
          ) : null}
        </span>
        <ApplicationRowStage
          stage={stage}
          shows={shows}
          status={statusText}
          nextInStatus={Boolean(nextStatus)}
          narrowNext={narrowNext}
          overdue={overdue}
          row={row}
        />
        <ApplicationRowTiming
          timing={timing}
          stage={stage}
          next={timingNext}
          overdue={overdue}
          shows={shows}
          row={row}
        />
      </SelectableRow>
      {props.onQuickMarkNoReply ? (
        <div
          className="absolute inset-y-0 right-3 z-10 flex items-center"
          data-row-quick-action
        >
          <Button
            aria-label={`Mark ${row.title} at ${row.company} as no reply`}
            data-row-mark-no-reply
            disabled={props.quickActionBusy}
            onClick={(event) => {
              event.stopPropagation();
              props.onQuickMarkNoReply?.(row.id);
            }}
            size="toolbar"
            title="Close as No reply (receipts and history are preserved)"
            type="button"
            variant="ghost"
          >
            Mark no reply
          </Button>
        </div>
      ) : null}
    </li>
  );
});

function applicationRowContent(
  row: TrackerRow,
  shows: (column: Column) => boolean,
) {
  const status = describeStatus(row);
  const tags = shows("tags") ? row.tags.join(", ") : "";
  const stage = shows("status") || shows("since");
  const timing = shows("next") || shows("applied");
  const next = shows("next") ? describeNext(row) : null;
  const label =
    next?.act && row.lane !== "unconfirmed"
      ? next.text.replace("Answer in Needs you", "Needs your answer")
      : row.status === "applied" && row.lane === "sent"
        ? "Waiting for a reply"
        : status.label;
  const statusText = { ...status, label };
  const nextInStatus = Boolean(
    shows("status") && next?.act && row.lane !== "unconfirmed",
  );
  return {
    status,
    statusText,
    tags,
    stage,
    timing,
    next,
    narrowNext: nextInStatus ? null : narrowNextStep(row, next),
    nextStatus: nextInStatus,
    timingNext:
      nextInStatus || (shows("status") && next && label.includes(next.text))
        ? null
        : next,
    overdue: row.nextAt && Date.parse(row.nextAt) <= Date.now(),
  };
}

function ApplicationRowStage({
  stage,
  shows,
  status,
  nextInStatus,
  narrowNext,
  overdue,
  row,
}: {
  stage: boolean;
  shows: (column: Column) => boolean;
  status: ReturnType<typeof describeStatus>;
  nextInStatus: boolean;
  narrowNext: { text: string; title: string } | null;
  overdue: string | boolean | null;
  row: TrackerRow;
}) {
  return stage ? (
    <span className="grid min-w-0 justify-items-start gap-0.5 text-(length:--text-small) leading-5">
      {shows("status") ? (
        <span
          className="contents"
          data-next-step={nextInStatus ? "act" : undefined}
        >
          <TrackerBadge status={status} />
        </span>
      ) : null}
      {narrowNext ? (
        <span
          className={cn(
            "max-w-full truncate font-medium @2xl/approw:hidden",
            overdue && "text-(--warning-text)",
          )}
          data-narrow-next
          title={narrowNext.title}
        >
          {narrowNext.text}
        </span>
      ) : null}
      {shows("since") ? (
        <span
          className={cn(
            "text-foreground-soft",
            narrowNext && "hidden @2xl/approw:inline",
          )}
        >
          {describeSince(row)}
        </span>
      ) : null}
    </span>
  ) : null;
}

function ApplicationRowTiming({
  timing,
  stage,
  next,
  overdue,
  shows,
  row,
}: {
  timing: boolean;
  stage: boolean;
  next: ReturnType<typeof describeNext> | null;
  overdue: string | boolean | null;
  shows: (column: Column) => boolean;
  row: TrackerRow;
}) {
  return timing ? (
    // Only where the list is wide enough to give it room: at 1024 a
    // mostly empty third column took the company's and title's width.
    <span
      className={cn(
        "min-w-0 gap-0.5 text-(length:--text-small) leading-5",
        shows("applied")
          ? "grid justify-items-end text-right"
          : stage
            ? "hidden @2xl/approw:grid"
            : "grid",
      )}
    >
      {next ? (
        <span
          className={cn(
            "truncate",
            next.act ? "font-medium" : "text-foreground-soft",
            overdue && "text-(--warning-text)",
          )}
          data-next-step={next.act ? "act" : "wait"}
          title={next.text}
        >
          {next.text}
        </span>
      ) : null}
      {shows("applied") ? (
        <time
          className="text-foreground-soft tabular-nums"
          dateTime={row.appliedAt ?? row.statusAt}
          title={
            row.appliedAt
              ? `Applied ${formatDay(row.appliedAt)}`
              : describeSince(row)
          }
        >
          {dayName(new Date(row.appliedAt ?? row.statusAt), new Date())}
        </time>
      ) : null}
    </span>
  ) : null;
}

function narrowNextStep(
  row: TrackerRow,
  next: ReturnType<typeof describeNext> | null,
) {
  return next
    ? row.nextAt
      ? { text: describeDue(row.nextAt), title: row.nextTitle ?? "" }
      : row.status === "applied" && next.act
        ? { text: next.text, title: next.text }
        : null
    : null;
}
