import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { cn } from "@renderer/lib/cn";
import type { RefObject } from "react";
import { Fragment } from "react";
import type { ListPaneProps, ListRefs } from "../list-pane-props";
import { ListReadError } from "../status/list-read-error";
import { jobFinderListRegionClassName } from "../rows/list-row";
import { ListRowSkeleton } from "../rows/list-row-skeleton";
import { ListScrollbar } from "./list-scrollbar";
import { isSelected } from "../selection/list-selection";
import type { useDrawnRows } from "../rows/use-drawn-rows";
import { withExiting } from "./use-list-motion";
import type { useListWindow } from "./use-list-window";

const LIST_REGION_WINDOWED_CLASS =
  "m-0 block list-none p-0 [contain:layout_style]"; /** Skeleton rows while a list loads: enough to fill a tall pane. */
const SKELETON_ROWS = 8;
type WindowState<Row extends { id: number }> = ReturnType<
  typeof useListWindow<Row>
>;
export function listContent<Row extends { id: number }>(
  props: ListPaneProps<Row>,
  rowCount: number,
  viewport: WindowState<Row>,
  exitingCount: number,
) {
  const { hasMore } = props;
  const { drawWindow, virtualizer } = viewport;
  // A windowed list never draws its leaving rows, so they hold nothing up.
  const leaving = drawWindow ? 0 : exitingCount;
  // The previous page can itself be a useful zero-result message.
  const awaitingRows =
    props.pending || (props.loading && !(props.stale && props.empty));
  const showSkeleton = rowCount === 0 && leaving === 0 && awaitingRows;
  const showEmpty = rowCount === 0 && leaving === 0 && !awaitingRows;
  const showEndNote = canShowEndNote(props, {
    showSkeleton,
    showEmpty,
    rowCount,
  });
  const hasTrailingContent = Boolean(
    (!hasMore && !showSkeleton && props.footer) || showEndNote || hasMore,
  );
  const showColumnHeaders = Boolean(props.columnHeaders && !showEmpty);
  const totalWindowSize =
    drawWindow && !showSkeleton ? virtualizer.getTotalSize() : 0;
  const fitContent = rowCount > 0 && !hasMore && !showSkeleton && !showEmpty;
  return {
    showSkeleton,
    showEmpty,
    showEndNote,
    hasTrailingContent,
    showColumnHeaders,
    totalWindowSize,
    fitContent,
  };
}
export function ListScrollPane<Row extends { id: number }>(input: {
  props: ListPaneProps<Row>;
  refs: ListRefs;
  sentinel: RefObject<HTMLDivElement | null>;
  viewport: WindowState<Row>;
  drawn: ReturnType<typeof useDrawnRows<Row>>;
  rows: readonly Row[];
  content: ReturnType<typeof listContent<Row>>;
}) {
  const {
    props,
    refs: { listRef, scrollRef },
    sentinel,
    viewport,
    drawn,
    rows,
    content,
  } = input;
  const { exiting, motion } = drawn;
  const {
    showEmpty,
    showSkeleton,
    showEndNote,
    hasTrailingContent,
    showColumnHeaders,
    totalWindowSize,
    fitContent,
  } = content;
  const { drawWindow, rowFocused } = viewport;
  const stale = props.stale ?? false;
  const { hasMore } = props;
  const scrollbarKey = [
    rows.length,
    totalWindowSize,
    Number(showEmpty),
    Number(Boolean(showSkeleton)),
    Number(hasTrailingContent),
    Number(showColumnHeaders),
  ].join(":");
  return (
    <div
      className={cn(
        "relative flex min-h-0 flex-col",
        fitContent ? "flex-auto" : "flex-1",
      )}
      data-list-scroll-frame
    >
      <div
        className={cn(
          "@container/row min-h-0 overflow-y-auto",
          fitContent ? "flex-auto" : "flex-1",
        )}
        data-list-scroll-region
        data-locked-pane-scroll-region
        data-scroll-gutter="none"
        ref={scrollRef}
      >
        {showEmpty ? (
          renderEmptyList(props)
        ) : (
          // One list element from loading to loaded, so the rows that
          // arrive replace the skeleton rows in place.
          <ul
            aria-busy={showSkeleton || stale || undefined}
            aria-label={props.label}
            className={
              drawWindow && !showSkeleton
                ? LIST_REGION_WINDOWED_CLASS
                : jobFinderListRegionClassName
            }
            data-list-collapsing={
              exiting.length > 0 || motion.size > 0 ? "" : undefined
            }
            data-list-flush-end={
              !hasTrailingContent && !showSkeleton ? "" : undefined
            }
            onBlur={() => {
              rowFocused.current = false;
            }}
            onFocus={(event) => {
              rowFocused.current =
                event.target.closest("[data-list-row-id]") !== null;
            }}
            ref={listRef}
            style={
              drawWindow && !showSkeleton
                ? { position: "relative", height: totalWindowSize }
                : undefined
            }
          >
            {drawListRows(input)}
          </ul>
        )}
        {hasMore || showSkeleton ? null : props.footer}
        {showEndNote ? (
          <p
            className="px-4 py-3 text-(length:--text-small) text-foreground-soft"
            data-list-end
          >
            {props.endNote}
          </p>
        ) : null}
        {hasMore ? (
          <div
            className="py-4 text-center text-(length:--text-small) text-foreground-muted"
            ref={sentinel}
          >
            Loading more…
          </div>
        ) : null}
      </div>
      <ListScrollbar
        contentRef={listRef}
        observeKey={showEmpty ? "empty" : "list"}
        scrollRef={scrollRef}
        syncKey={scrollbarKey}
      />
    </div>
  );
}

function canShowEndNote<Row extends { id: number }>(
  props: ListPaneProps<Row>,
  state: {
    showSkeleton: boolean | undefined;
    showEmpty: boolean;
    rowCount: number;
  },
) {
  const { showSkeleton, showEmpty, rowCount } = state;
  const { hasMore } = props;
  return Boolean(
    props.endNote &&
    !props.footer &&
    !hasMore &&
    !showSkeleton &&
    !showEmpty &&
    !props.error &&
    rowCount > 0,
  );
}

function drawListRows<Row extends { id: number }>(
  input: Parameters<typeof ListScrollPane<Row>>[0],
) {
  const {
    props,
    drawn: { drawnWindowItems, exiting, motion },
    rows,
    content: { showSkeleton },
    viewport: { drawWindow, variableRowHeight, virtualizer },
  } = input;
  return showSkeleton ? (
    <LoadingPlaceholder immediate={props.immediatePlaceholder ?? false}>
      {Array.from({ length: SKELETON_ROWS }, (_, index) => (
        <Fragment key={`skeleton-${index}`}>
          {props.renderSkeletonRow ? (
            props.renderSkeletonRow(index)
          ) : (
            <ListRowSkeleton index={index} />
          )}
        </Fragment>
      ))}
    </LoadingPlaceholder>
  ) : drawWindow ? (
    <>
      {drawnWindowItems.map((item) => {
        const row = rows[item.index];
        if (!row) return null;
        return (
          <Fragment key={row.id}>
            {props.renderRow(row, {
              active: row.id === props.activeId,
              checked: isSelected(props.selection, row.id),
              last: item.index === rows.length - 1,
              index: item.index,
              top: item.start,
              setSize: props.totalCapped ? -1 : props.total,
              measureRef: variableRowHeight
                ? virtualizer.measureElement
                : undefined,
              motion: motion.get(row.id),
            })}
          </Fragment>
        );
      })}
    </>
  ) : (
    withExiting(rows, exiting).map((entry) =>
      "exiting" in entry ? (
        <Fragment key={`exiting-${entry.row.id}`}>
          {props.renderRow(entry.row, {
            active: false,
            checked: false,
            exiting: true,
          })}
        </Fragment>
      ) : (
        <Fragment key={entry.id}>
          {props.renderRow(entry, {
            active: entry.id === props.activeId,
            checked: isSelected(props.selection, entry.id),
            last: entry === rows[rows.length - 1],
          })}
        </Fragment>
      ),
    )
  );
}

function renderEmptyList<Row extends { id: number }>(
  props: ListPaneProps<Row>,
) {
  return (
    <div className="p-6">
      {props.error && props.onRetry ? (
        <ListReadError
          error={props.error}
          onRetry={props.onRetry}
          what={props.label}
        />
      ) : (
        props.empty
      )}
    </div>
  );
}
