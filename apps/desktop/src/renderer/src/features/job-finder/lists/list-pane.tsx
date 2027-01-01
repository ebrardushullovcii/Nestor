import { cn } from "@renderer/lib/cn";
import { useContext, useEffect, useMemo, useRef, type RefObject } from "react";
import {
  KeptRouteVisibilityContext,
  useEffectWhileKeptRouteShown,
} from "../shared/layout/kept-route-visibility";
import type { ListPaneProps } from "./list-pane-props";
import { ListReadError } from "./status/list-read-error";
import { ListModeContext } from "./rows/list-row-press";
import { listContent, ListScrollPane } from "./windowing/list-scroll-pane";
import { isSelecting } from "./selection/list-selection";
import { ListStatusBar, useListStatus } from "./status/list-status-bar";
import { useDrawnRows } from "./rows/use-drawn-rows";
import { useListAnchor } from "./windowing/use-list-anchor";

import { useListReveal } from "./windowing/use-list-reveal";
import { useListBarFocus, useListRowFocus } from "./rows/use-list-row-focus";
import { useListWindow } from "./windowing/use-list-window";
import { useRowsDuringWheel } from "./rows/use-rows-during-wheel";

/**
 * The list half of a list screen. Its header has two rows of fixed height:
 * the list's own tools (filter, sort), which stay put in every mode, and a
 * status row that shows the count and a Select button, or, in select mode,
 * the tri-state box, "N selected", "Select all N matching", the list's bulk
 * actions, Clear and Done. Then the rows (or skeleton rows while they load),
 * and more rows as the person scrolls to the end. Rows render through
 * `renderRow`, usually as a `ListRowFrame`.
 */
export function ListPane<Row extends { id: number }>(
  props: ListPaneProps<Row>,
) {
  const visibility = useContext(KeptRouteVisibilityContext);
  const sentinel = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const windowed = props.windowed ?? false;
  const stale = props.stale ?? false;
  const { rows, listKey, lastUserWheelAtRef, watchUserScroll } =
    useRowsDuringWheel(props, scrollRef, windowed, stale);
  const selecting = isSelecting(props.selection);
  const selectingRef = useRef(selecting);
  selectingRef.current = selecting;
  const mode = useMemo(() => ({ isSelecting: () => selectingRef.current }), []);
  const refs = { listRef, scrollRef };
  const viewport = useListWindow({
    props,
    ...refs,
    rows,
    visibility,
    windowed,
    stale,
  });
  useEffect(watchUserScroll, [windowed]);
  const drawn = useDrawnRows({
    props,
    refs,
    viewport,
    rows,
    listKey,
    visibility,
    lastUserWheelAtRef,
  });
  useListPagination(props, sentinel);
  useListReveal({
    props,
    refs,
    viewport,
    visibility,
    windowed,
    stale,
    lastUserWheelAtRef,
  });
  useListRowFocus(listRef, props.activeId, viewport.rowFocused, visibility);
  const { sectionRef, barFocus } = useListBarFocus();
  useListAnchor({ props, refs, viewport, rows, listKey, lastUserWheelAtRef });
  const content = listContent(
    props,
    rows.length,
    viewport,
    drawn.exiting.length,
  );
  const status = useListStatus(props, rows, selecting);
  const { fitContent, showEmpty, showSkeleton, showColumnHeaders } = content;
  return (
    <ListModeContext.Provider value={mode}>
      <section
        aria-label={props.label}
        // Stacked above its details the page scrolls, so the list keeps a
        // height of its own: about five rows, never one. Under a details
        // sheet the list has the whole height instead.
        className={cn(
          "group/list surface-panel-shell relative flex min-h-0 min-w-0 flex-col overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) split:h-full",
          props.fillStacked
            ? "h-full"
            : "stacked:h-[min(36rem,75vh)] stacked:shrink-0",
          // Beside its details, a whole list shorter than the pane ends at
          // its last row (and its end note) instead of sitting over a tall
          // blank card; a longer one still fills the height and scrolls.
          // While it loads it keeps the full height its skeleton draws.
          fitContent && "split:h-auto split:max-h-full split:self-start",
        )}
        data-density={props.compact ? "compact" : undefined}
        data-fit-content={fitContent ? "" : undefined}
        data-selecting={selecting ? "true" : "false"}
        ref={sectionRef}
      >
        {props.toolbar ? (
          <div
            className={cn(
              "flex shrink-0 items-center border-b border-(--surface-panel-border) px-3",
              props.compact ? "min-h-11 gap-1.5 py-1.5" : "min-h-12 gap-2 py-2",
            )}
            data-list-toolbar
          >
            {props.toolbar}
          </div>
        ) : null}
        {props.notice ? (
          <div
            className="shrink-0 border-b border-(--surface-panel-border) px-3 py-2 empty:hidden"
            data-list-notice
          >
            {props.notice}
          </div>
        ) : null}
        <ListStatusBar props={props} status={status} barFocus={barFocus} />
        {props.noticeAfterSummary ? (
          <div
            className="shrink-0 border-b border-(--surface-panel-border) px-3 py-1"
            data-list-notice
          >
            {props.noticeAfterSummary}
          </div>
        ) : null}
        {/* The first row starts at scroll offset zero. Keep fixed content
            outside the viewport measured by the virtualizer and scrollbar. */}
        {props.error && props.onRetry && !showEmpty && !showSkeleton ? (
          <ListReadError
            error={props.error}
            inline
            onRetry={props.onRetry}
            what={props.label}
          />
        ) : null}
        {showColumnHeaders ? (
          <div
            className="shrink-0 border-b border-(--surface-panel-border)"
            data-list-column-headers
          >
            {props.columnHeaders}
          </div>
        ) : null}
        <ListScrollPane
          props={props}
          refs={refs}
          sentinel={sentinel}
          viewport={viewport}
          drawn={drawn}
          rows={rows}
          content={content}
        />
      </section>
    </ListModeContext.Provider>
  );
}

function useListPagination<Row extends { id: number }>(
  props: ListPaneProps<Row>,
  sentinel: RefObject<HTMLDivElement | null>,
) {
  const { hasMore, onLoadMore } = props;
  useEffectWhileKeptRouteShown(() => {
    const node = sentinel.current;
    if (!node || !hasMore) return undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) onLoadMore();
      },
      { rootMargin: "600px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, onLoadMore, props.rows.length]);
}
