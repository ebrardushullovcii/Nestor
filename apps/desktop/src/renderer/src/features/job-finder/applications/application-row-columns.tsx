import { LIST_ROW_SELECT_PAD_CLASS } from "../lists";
import { cn } from "@renderer/lib/cn";
import type { Column, Density } from "./application-view-preferences";

/** Pinned column headers matching `ApplicationRow`'s grid and select padding. */
export function ApplicationColumnHeaders(props: {
  columns: readonly Column[];
  quickActionSpace: boolean;
}) {
  const shows = (column: Column) => props.columns.includes(column);
  const stage = shows("status") || shows("since");
  const timing = shows("next") || shows("applied");
  const stageHeading =
    shows("status") && shows("since")
      ? "Status · Since"
      : shows("status")
        ? "Status"
        : "Since";
  const timingHeading =
    shows("next") && shows("applied")
      ? "Next · Applied"
      : shows("next")
        ? "Next"
        : "Applied";
  return (
    <div className="@container/approw min-w-0">
      <div
        className={cn(
          applicationRowGridClassName(stage, timing),
          LIST_ROW_SELECT_PAD_CLASS,
          props.quickActionSpace && "pr-32",
          "border-b-0 pl-4 py-1.5 text-xs font-medium text-foreground-muted",
        )}
      >
        <span className="truncate">
          {shows("tags") ? "Company · Role · Tags" : "Company · Role"}
        </span>
        {stage ? <span className="truncate">{stageHeading}</span> : null}
        {timing ? (
          <span
            className={cn(
              "truncate",
              stage ? "hidden @2xl/approw:block" : "block",
            )}
          >
            {timingHeading}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The row box: the same flat divider rows as every other list (no rounded
 * card of its own), with the columns the person chose.
 */
/**
 * The status column fits the longest status chip ("Sent? Check the site",
 * "Filling in the form") whole, at every width: the company and title
 * truncate first, a chip never does.
 */
export function applicationRowGridClassName(stage: boolean, timing: boolean) {
  return cn(
    "grid w-full items-center gap-3 rounded-none border-x-0 border-t-0 border-b border-b-(--surface-panel-border) pr-4 text-left text-sm focus-visible:z-10",
    stage && timing
      ? "grid-cols-[minmax(8rem,1fr)_9.5rem] @2xl/approw:grid-cols-[minmax(14rem,1.65fr)_9.5rem_minmax(10rem,1fr)]"
      : stage
        ? "grid-cols-[minmax(8rem,1fr)_9.5rem]"
        : timing
          ? "grid-cols-[minmax(10rem,1fr)_minmax(11rem,1fr)]"
          : "grid-cols-1",
  );
}

/** A loading row laid out like `ApplicationRow` with the same columns. */
export function ApplicationRowSkeleton(props: {
  columns: readonly Column[];
  density: Density;
  index: number;
}) {
  const shows = (column: Column) => props.columns.includes(column);
  const stage = shows("status") || shows("since");
  const timing = shows("next") || shows("applied");
  const widths = ["w-2/5", "w-1/2", "w-1/3", "w-3/5"] as const;
  return (
    <li
      aria-hidden="true"
      className="@container/approw min-w-0"
      data-list-row-skeleton
    >
      <div
        className={cn(
          applicationRowGridClassName(stage, timing),
          "px-4",
          props.density === "compact" ? "py-1.5" : "py-3",
        )}
      >
        <span className="grid min-w-0">
          <span className="flex h-5 items-center">
            <span
              className={cn(
                "skeleton block h-3",
                widths[props.index % widths.length],
              )}
            />
          </span>
          <span className="flex h-4 items-center">
            <span className="skeleton block h-2.5 w-3/5" />
          </span>
        </span>
        {stage ? (
          <span className="grid gap-0.5">
            {shows("status") ? (
              <span className="skeleton block h-5 w-20" />
            ) : null}
            {shows("since") ? (
              <span className="flex h-4 items-center">
                <span className="skeleton block h-2.5 w-16" />
              </span>
            ) : null}
          </span>
        ) : null}
        {timing ? (
          <span
            className={cn(
              "gap-0.5",
              stage ? "hidden @2xl/approw:grid" : "grid",
            )}
          >
            {shows("next") ? (
              <span className="flex h-4 items-center">
                <span className="skeleton block h-2.5 w-28" />
              </span>
            ) : null}
            {shows("applied") ? (
              <span className="flex h-4 items-center">
                <span className="skeleton block h-2.5 w-20" />
              </span>
            ) : null}
          </span>
        ) : null}
      </div>
    </li>
  );
}
