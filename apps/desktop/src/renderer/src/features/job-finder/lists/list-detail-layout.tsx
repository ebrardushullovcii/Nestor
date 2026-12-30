import type { AssistantJobView, AssistantTrackerView } from "@nestor/contracts";
import { cn } from "@renderer/lib/cn";
import {
  createContext,
  useContext,
  useId,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import {
  LIST_DETAIL_COLUMNS_CLASS,
  TABLE_DETAIL_COLUMNS_CLASS,
} from "./list-detail-columns";
import { DetailSheetForcedContext } from "./sheet-mode";
import { useSheetFocus } from "./use-sheet-focus";
import { useSheetOverAssistant } from "./use-sheet-over-assistant";

/** The default id list rows point at when rendered outside `ListDetailLayout`. */
export const LIST_DETAIL_REGION_ID = "list-detail";

const ListDetailRegionIdContext = createContext<string>(LIST_DETAIL_REGION_ID);

/** The id of the nearest `ListDetailLayout`'s details region (unique per mounted layout). */
export function useListDetailRegionId(): string {
  return useContext(ListDetailRegionIdContext);
}
/**
 * Whether lists and their details stack right now: the `stacked` variant in
 * styles/globals.css, read in script (below 1024px, or below 1280px while
 * the assistant is docked).
 */
export function isStackedLayout(): boolean {
  // In rem of the root font, as the variant's container query measures it:
  // larger text stacks the panes as a narrower window would.
  const rootPx =
    parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const width = (document.body?.clientWidth || window.innerWidth) / rootPx;
  if (width < 64) return true;
  return (
    width < 80 &&
    document.documentElement.getAttribute("data-assistant-sidebar") === "docked"
  );
}

/**
 * The one list and details layout: the list on the left, the selected row's
 * details on the right wherever there is room (the `split` variant: from
 * 1024px, or 1280px beside a docked assistant), stacked otherwise. Every
 * list screen uses it; `table` gives the list most of the width.
 *
 * With `sheet`, a stacked layout never scrolls the page: the list keeps the
 * whole height and the details open as a sheet over it (`sheet.open`), so
 * the list underneath keeps its place and its open row.
 */
export function ListDetailLayout(props: {
  list: ReactNode;
  detail: ReactNode;
  table?: boolean;
  state?: AssistantJobView;
  applicationState?: AssistantTrackerView;
  /**
   * `onClose` puts the sheet away: Escape inside it, and the layout leaving
   * sheet mode (a wider window, the assistant undocked, details that fit
   * beside the list again).
   */
  sheet?: { open: boolean; onClose?: () => void };
  /** The split's columns, instead of the shared list-and-details split. */
  columnsClassName?: string;
  /**
   * The details need more width than the split can give at this size: the
   * list takes the whole width and the details open as a sheet over it, as
   * they do where the layout stacks. Needs `sheet`.
   */
  sheetAlways?: boolean;
  /** The layout's own box, for a screen that measures its width. */
  rootRef?: Ref<HTMLDivElement>;
  /** Custom properties the columns read (`--reading-list`). */
  rootStyle?: CSSProperties;
  /**
   * An always-sheet opened beside the docked assistant spans the chat's
   * width too (the chat comes back on Back), for details that cannot be
   * read in the main column alone (a resume page at 1024).
   */
  sheetOverAssistant?: boolean;
  /**
   * Explicit id for this layout's details region. Defaults to a per-instance
   * unique id so multiple kept routes never share `id="list-detail"`.
   */
  detailId?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const generatedDetailId = useId();
  const detailId =
    props.detailId ??
    `${LIST_DETAIL_REGION_ID}-${generatedDetailId.replace(/[^a-zA-Z0-9_-]+/gu, "") || "panel"}`;
  const always = props.sheetAlways ?? false;
  const open = props.sheet?.open ?? false;
  const overAssistant = useSheetOverAssistant({
    enabled: (props.sheetOverAssistant ?? false) && always && open,
    panelRef,
  });
  useSheetFocus({
    open,
    always,
    onClose: props.sheet?.onClose,
    listRef,
    panelRef,
  });
  const stateJson = useMemo(
    () => (props.state ? JSON.stringify(props.state) : undefined),
    [props.state],
  );
  const applicationStateJson = useMemo(
    () =>
      props.applicationState
        ? JSON.stringify(props.applicationState)
        : undefined,
    [props.applicationState],
  );
  const columns =
    props.columnsClassName ??
    (props.table ? TABLE_DETAIL_COLUMNS_CLASS : LIST_DETAIL_COLUMNS_CLASS);
  if (props.sheet) {
    return (
      <ListDetailRegionIdContext.Provider value={detailId}>
        <DetailSheetForcedContext.Provider value={always}>
          <div
            className={cn(
              "relative grid min-h-72 flex-1 grid-rows-[minmax(0,1fr)] gap-4 split:h-full",
              always ? "h-full grid-cols-[minmax(0,1fr)]" : columns,
            )}
            data-application-list-state={applicationStateJson}
            data-detail-sheet={open ? "open" : "closed"}
            data-detail-sheet-always={always ? "" : undefined}
            data-job-list-state={stateJson}
            ref={props.rootRef}
            style={props.rootStyle}
          >
            {/* `contents`: the list stays the grid's own column; the wrapper
                only carries `inert` while a sheet covers it. */}
            <div className="contents" data-detail-sheet-list ref={listRef}>
              {props.list}
            </div>
            <div
              className={cn(
                "flex min-h-0 min-w-0 flex-col",
                sheetClass(always, open),
                // No details to show (nothing to pick yet): no column for them.
                props.detail === null && "hidden",
              )}
              data-detail-sheet-panel
              data-detail-sheet-over-assistant={overAssistant ? "" : undefined}
              ref={panelRef}
              style={overAssistant ?? undefined}
            >
              {props.detail}
            </div>
          </div>
        </DetailSheetForcedContext.Provider>
      </ListDetailRegionIdContext.Provider>
    );
  }
  return (
    <ListDetailRegionIdContext.Provider value={detailId}>
      <div
        data-application-list-state={applicationStateJson}
        data-job-list-state={stateJson}
        className={cn(
          "grid min-h-0 flex-1 gap-4 split:h-full split:grid-rows-[minmax(0,1fr)]",
          columns,
        )}
        ref={props.rootRef}
        style={props.rootStyle}
      >
        {props.list}
        {props.detail}
      </div>
    </ListDetailRegionIdContext.Provider>
  );
}

function sheetClass(always: boolean, open: boolean) {
  return always
    ? open
      ? "absolute inset-0 z-20 overflow-hidden rounded-(--radius-panel) bg-(--background) shadow-lg"
      : "hidden"
    : open
      ? "stacked:absolute stacked:inset-0 stacked:z-20 stacked:overflow-hidden stacked:rounded-(--radius-panel) stacked:bg-(--background) stacked:shadow-lg"
      : "stacked:hidden";
}
