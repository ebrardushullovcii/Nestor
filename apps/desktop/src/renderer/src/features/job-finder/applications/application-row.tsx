import { type TrackerRow } from "@nestor/contracts";
import { memo } from "react";
import { Button } from "@renderer/components/ui/button";
import { SelectableRow } from "@renderer/components/ui/selectable-row";
import { TrackerBadge } from "../application-detail/tracker-badge";
import {
  LIST_ROW_SELECT_PAD_CLASS,
  ListRowCheck,
  listRowPlacement,
  useListDetailRegionId,
  useRowPress,
  type ListRowState,
} from "../lists";
import { cn } from "@renderer/lib/cn";
import {
  describeSince,
  describeDue,
  describeNext,
  describeStatus,
  formatDay,
} from "../application-detail/tracker-format";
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
  const status = describeStatus(row);
  const tags = shows("tags") && row.tags.length > 0 ? row.tags.join(", ") : "";
  // Two lines a column, so the company keeps its room beside the dates.
  const stage = shows("status") || shows("since");
  const timing = shows("next") || shows("applied");
  const press = useRowPress(row.id, props.onActivate, props.onToggle);
  // Wide rows fill their third column with the next step: the scheduled
  // one, else what the stage waits on, so no row ends in empty width.
  const next = shows("next") ? describeNext(row) : null;
  // A narrow list has no timing column, so the status column's second line
  // carries the next step instead of "Since": when it is due, or how long
  // a Quiet row has gone without news.
  const narrowNext = narrowNextStep(row, timing ? next : null);
  const overdue = row.nextAt && Date.parse(row.nextAt) <= Date.now();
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
          row.company,
          row.title,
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
          <span className="truncate font-semibold" title={row.company}>
            {row.company}
          </span>
          <span
            className="line-clamp-2 text-(length:--text-small) leading-5 text-foreground-soft"
            title={tags ? `${row.title} · ${tags}` : row.title}
          >
            {row.title}
            {tags ? ` · ${tags}` : ""}
          </span>
        </span>
        <ApplicationRowStage
          stage={stage}
          shows={shows}
          status={status}
          narrowNext={narrowNext}
          overdue={overdue}
          row={row}
        />
        <ApplicationRowTiming
          timing={timing}
          stage={stage}
          next={next}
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
            variant="outline"
          >
            Mark no reply
          </Button>
        </div>
      ) : null}
    </li>
  );
});

function ApplicationRowStage({
  stage,
  shows,
  status,
  narrowNext,
  overdue,
  row,
}: {
  stage: boolean;
  shows: (column: Column) => boolean;
  status: ReturnType<typeof describeStatus>;
  narrowNext: { text: string; title: string } | null;
  overdue: string | boolean | null;
  row: TrackerRow;
}) {
  return stage ? (
    <span className="grid min-w-0 justify-items-start gap-0.5 text-(length:--text-small) leading-5">
      {shows("status") ? (
        <TrackerBadge className="whitespace-nowrap" status={status} />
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
        stage ? "hidden @2xl/approw:grid" : "grid",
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
      {/* One date per row: an application still at Applied already
        says "Since" that day. */}
      {shows("applied") &&
      row.appliedAt &&
      !(
        shows("since") &&
        row.status === "applied" &&
        formatDay(row.statusAt) === formatDay(row.appliedAt)
      ) ? (
        <span className="text-foreground-soft">
          Applied {formatDay(row.appliedAt)}
        </span>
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
