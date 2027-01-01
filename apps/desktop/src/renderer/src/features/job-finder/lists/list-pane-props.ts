import type { RefObject } from "react";
import {
  type Dispatch,
  type ReactNode,
  type Ref,
  type SetStateAction,
} from "react";
import type { ListRowState } from "./rows/list-row-placement";
import { type ListSelection } from "./selection/list-selection";

export interface ListPaneProps<Row extends { id: number }> {
  label: string;
  /**
   * Which list this is (its tab and filter): rows of another list never
   * fade out of it. The label by default.
   */
  listKey?: string;
  rows: readonly Row[];
  /** How many rows match; exact once a capped count is read. */
  total: number;
  totalCapped: boolean;
  loading: boolean;
  /**
   * The rows and summary are the previous filter's, kept drawn (and marked
   * busy) while this one's first rows are read, so the list never blanks
   * for a frame. The rows that replace them are a new list: none of them
   * slides or fades as if it moved within the old one.
   */
  stale?: boolean;
  /** Leave room for a second line when a fit count and actions wrap. */
  reserveSummaryLine?: boolean;
  /**
   * Rows are on their way although none are here yet (a first search is
   * running): skeleton rows instead of the empty message.
   */
  pending?: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
  onVisibleRows?: (rows: readonly Row[]) => void;
  activeId: number | null;
  selection: ListSelection;
  onSelectionChange: Dispatch<SetStateAction<ListSelection>>;
  selectedCount: number;
  /** "Select all" on a capped list while its exact count is read. */
  counting?: boolean;
  /**
   * Instead of "N selected", when the count could not be read ("Couldn't
   * count"): the bar never states a number the work would not match.
   */
  countText?: string | undefined;
  renderRow: (row: Row, state: ListRowState) => ReactNode;
  /** A loading row shaped like this list's rows; `ListRowSkeleton` by default. */
  renderSkeletonRow?: (index: number) => ReactNode;
  /**
   * Paint the loading rows on the first frame instead of after a short
   * wait. For a screen's first read, where the rows are the whole pane and
   * a held-back placeholder leaves it empty for as long as the read takes.
   */
  immediatePlaceholder?: boolean;
  /** Filter, sort and other tools; shown in every mode. */
  toolbar?: ReactNode;
  /** Optional list notices rendered cleanly below the toolbar (never inside `[data-list-toolbar]`). */
  notice?: ReactNode;
  noticeAfterSummary?: ReactNode;
  /** Optional column header strip rendered cleanly above the scrolling rows. */
  columnHeaders?: ReactNode;
  /** The status row outside select mode; "N jobs" by default. */
  summary?: ReactNode;
  /** The list's bulk actions in select mode, main one first. */
  bulkActions?: ReactNode;
  empty: ReactNode;
  /**
   * The last read failed: the full error state with no rows, a one-line
   * warning above rows already shown. Both offer `onRetry`.
   */
  error?: string | null;
  onRetry?: () => void;
  /** Below the rows (or the empty message): a group that is not selectable. */
  footer?: ReactNode;
  /**
   * Under the last row of a whole list with no footer: one quiet line on
   * what fills it next, so a short list ends on purpose, not in blank pane.
   */
  endNote?: ReactNode;
  /** Singular noun for the rows, e.g. "job". */
  noun?: string;
  /** Stacked, the list takes the full height (its details open as a sheet). */
  fillStacked?: boolean;
  /**
   * Draw only the rows in view (plus the open one), so a list of thousands
   * costs what a list of twenty does. Rows must share one height and place
   * themselves with `listRowPlacement`.
   */
  windowed?: boolean;
  /**
   * Initial height estimate (px) for windowed rows before the first DOM
   * measurement, so denser lists avoid an extra mount-time re-layout pass.
   */
  estimatedRowHeight?: number;
  /**
   * Measure each windowed row individually so 1-line and 2-line rows pack
   * with 0px gap instead of padding shorter rows to the tallest row's height.
   */
  variableRowHeight?: boolean;
  /** Imperative handle to scroll the active row back into view (e.g. "Show in list"). */
  revealActiveRef?: Ref<() => void>;
  /**
   * Tighter vertical padding in the toolbar (6px), status bar (4px) and rows
   * (6px, 2px between lines), with the same type sizes and controls. Find
   * jobs only, so six whole rows show at 1280×720; every other list keeps
   * the default rhythm.
   */
  compact?: boolean;
}
export type ListRefs = {
  listRef: RefObject<HTMLUListElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
};
