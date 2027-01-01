import { Button } from "@renderer/components/ui/button";
import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { modShortcut } from "@renderer/components/workspace/platform";
import { cn } from "@renderer/lib/cn";
import { ListChecks } from "lucide-react";
import type { RefObject } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { formatCount } from "../job-format";
import type { ListPaneProps } from "../list-pane-props";
import { allLoadedSelected, SELECTING } from "../selection/list-selection";
import { ListSelectionBar } from "../selection/list-selection-bar";

export function useListStatus<Row extends { id: number }>(
  props: ListPaneProps<Row>,
  rows: readonly Row[],
  selecting: boolean,
) {
  const noun = props.noun ?? "job";

  const stale = props.stale ?? false;
  const selectionBar = useSelectionStatus(props, rows, noun);
  const { totalText, nouns } = selectionBar;
  const select = props.onSelectionChange;
  // No "0 jobs" over rows that are on their way.
  // A summary held over from the previous filter stays as it was.
  const summaryLoading = Boolean(
    (props.loading && !stale) || (props.pending && rows.length === 0),
  );
  const summary = summaryLoading ? (
    <span
      aria-label={`Loading ${noun}s`}
      className="inline-block h-3 w-20 align-middle"
      role="status"
    >
      <LoadingPlaceholder immediate={props.immediatePlaceholder ?? false}>
        <span className="skeleton block size-full" />
      </LoadingPlaceholder>
    </span>
  ) : props.error && rows.length === 0 ? null : (
    (props.summary ?? (
      <span className="tabular-nums">
        {totalText} {nouns}
      </span>
    ))
  );

  // A count read again (a filter or fit floor changed) keeps the summary's
  // height while it loads: a wrapped summary does not fold to the one-line
  // placeholder and back, so the rows under it never bounce.
  const summaryRef = useRef<HTMLDivElement>(null);
  const loadedSummaryHeight = useRef(0);
  useEffect(() => {
    if (summaryLoading || selecting) return;
    const box = summaryRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      const borderBlockSize = entry?.borderBoxSize?.[0]?.blockSize;
      const height =
        borderBlockSize && borderBlockSize > 0
          ? borderBlockSize
          : (entry?.contentRect.height ?? 0);
      if (height > 0) loadedSummaryHeight.current = Math.round(height);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [summaryLoading, selecting]);
  useLayoutEffect(() => {
    const box = summaryRef.current;
    if (!box) return;
    if (summaryLoading) {
      if (loadedSummaryHeight.current > 0) {
        box.style.minHeight = `${loadedSummaryHeight.current}px`;
      }
      return;
    }
    if (box.style.minHeight !== "") {
      box.style.minHeight = "";
    }
  }, [summaryLoading, selecting]);
  return {
    selecting,
    summary,
    summaryRef,
    select,
    noun,
    stale,
    empty: rows.length === 0,
    selectionBar,
  };
}
export function ListStatusBar<Row extends { id: number }>(input: {
  props: ListPaneProps<Row>;
  status: ReturnType<typeof useListStatus<Row>>;
  barFocus: RefObject<HTMLElement | null>;
}) {
  const {
    props,
    status: {
      selecting,
      summary,
      summaryRef,
      select,
      noun,
      stale,
      empty,
      selectionBar,
    },
    barFocus,
  } = input;
  return (
    <header
      className={cn(
        // Selection actions can take additional rows on a narrow list.
        "@container/listbar flex shrink-0 items-center gap-2 border-b border-(--surface-panel-border) px-3",
        // A reserved bar holds two summary lines (16 + 2 × 20 and
        // the border), so a count that wraps to a second line and back
        // never moves the rows. Compact, the bar's own 4px above and
        // below replace its lines' 8px offsets (4 + 24 + 4 and the
        // border for one line).
        props.compact
          ? cn("py-1", props.reserveSummaryLine ? "min-h-12" : "min-h-8")
          : props.reserveSummaryLine
            ? "min-h-14"
            : "min-h-10",
        // A list that could not be read has no count to show and no
        // rows to select: no empty bar over its error.
        props.error && empty && !selecting && "hidden",
      )}
      data-list-status
      onBlur={(event) => {
        // Focus that moves on by itself (Tab, a click elsewhere) is
        // the person's; only a button that disappears hands it on.
        if (event.relatedTarget) barFocus.current = null;
      }}
      onFocus={(event) => {
        barFocus.current = event.target;
      }}
    >
      {selecting ? (
        <ListSelectionBar props={props} state={selectionBar} />
      ) : (
        <>
          {/* The summary's first line and the Select button share one
                  centre line, 20px down, as in a one-line 40px bar: a summary
                  that wraps grows downward and never pulls Select below its
                  first line. Both Select and inline summary actions ("Show all")
                  use the 24px micro-control tier so rowmates match cleanly. */}
          <div
            aria-busy={stale || undefined}
            className={cn(
              "min-w-0 flex-1 self-start text-(length:--text-small) leading-5 text-foreground-soft",
              !props.compact && "py-2",
            )}
            data-list-summary
            ref={summaryRef}
          >
            {summary}
          </div>
          <Button
            className={cn(
              "shrink-0 self-start",
              !props.compact && "mt-2",
              empty && "invisible",
            )}
            disabled={empty}
            onClick={() => select(SELECTING)}
            size="xs"
            title={`Select ${noun}s to act on several at once · X or ${modShortcut("A")}`}
            type="button"
            variant="ghost"
          >
            <ListChecks aria-hidden="true" />
            Select
          </Button>
        </>
      )}
    </header>
  );
}

function useSelectionStatus<Row extends { id: number }>(
  props: ListPaneProps<Row>,
  rows: readonly Row[],
  noun: string,
) {
  const hasMore = props.hasMore;
  const complete = !hasMore && !props.totalCapped && rows.length >= props.total;
  const loadedAll = allLoadedSelected(props.selection, rows);
  const allChecked =
    rows.length > 0 &&
    (props.selection.all
      ? props.selection.ids.size === 0
      : loadedAll && complete);
  const capped = props.totalCapped ? "+" : "";
  const formattedTotal = useMemo(() => formatCount(props.total), [props.total]);
  const totalText = `${formattedTotal}${capped}`;
  const nouns = `${noun}${props.total === 1 ? "" : "s"}`;
  const formattedSelected = useMemo(
    () => (props.selectedCount === 0 ? "0" : formatCount(props.selectedCount)),
    [props.selectedCount],
  );
  const selectedText = `${formattedSelected}${props.selection.all ? capped : ""}`;
  // "Select all N matching" is in the bar from the moment select mode
  // opens, not only once every loaded row is ticked: the scope a bulk
  // action can reach is always stated in words.
  const offerAll =
    !props.selection.all &&
    rows.length > 0 &&
    !allChecked &&
    (props.totalCapped || props.selectedCount < props.total);
  const allMatchingLabel = props.totalCapped
    ? "Select all matching"
    : `Select all ${totalText} matching`;

  return {
    rows,
    noun,
    complete,
    totalText,
    nouns,
    allChecked,
    selectedText,
    offerAll,
    allMatchingLabel,
  };
}
