import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
} from "@tanstack/react-virtual";
import { ListChecks } from "lucide-react";
import {
  createContext,
  Fragment,
  memo,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type MouseEvent,
  type ReactNode,
  type Ref,
  type SetStateAction,
} from "react";
import type { AssistantJobView, AssistantTrackerView } from "@nestor/contracts";

import { Button } from "@renderer/components/ui/button";
import {
  Checkbox,
  CheckboxBox,
  checkboxTargetClassName,
} from "@renderer/components/ui/checkbox";
import {
  FitText,
  estimateRemainingFitRoom,
  observedElementWidth,
  reasonLines,
} from "@renderer/components/ui/fit-text";
import { LoadingPlaceholder } from "@renderer/components/ui/loading-placeholder";
import { SelectableRow } from "@renderer/components/ui/selectable-row";
import {
  jobFinderListRegionClassName,
  jobFinderListRowBadgeSlotClassName,
  jobFinderListRowClassName,
  jobFinderListRowLinesClassName,
  jobFinderListRowMetaClassName,
  jobFinderListRowStatusClassName,
  jobFinderListRowTitleClassName,
  jobFinderListRowTitleLineClassName,
} from "@renderer/features/job-finder/components/list-row";
import {
  LIST_DETAIL_COLUMNS_CLASS,
  TABLE_DETAIL_COLUMNS_CLASS,
} from "@renderer/features/job-finder/components/list-detail-columns";
import {
  KeptRouteVisibilityContext,
  useEffectWhileKeptRouteShown,
} from "@renderer/features/job-finder/lib/kept-route-visibility";
import { cn } from "@renderer/lib/cn";
import { prefersMotion } from "@renderer/lib/motion";

import { formatCount } from "./job-format";
import {
  allLoadedSelected,
  clearSelected,
  isSelected,
  isSelecting,
  NO_SELECTION,
  SELECTING,
  selectAll,
  stepSelectAll,
  type ListSelection,
} from "./list-selection";
import { ListReadError } from "./list-read-error";
import { ListRowMeta } from "./list-row-meta";
import { ListScrollbar } from "./list-scrollbar";
import { rowName } from "./row-name";
import { DetailSheetForcedContext } from "./sheet-mode";
import { modShortcut } from "./platform-keys";

/** "Employer · Place · Mode", then without its last parts, down to the employer. */
function metaLines(meta: string, minimum?: string): string[] {
  const lines = [meta];
  const floor = minimum?.length ?? 0;
  let end = meta.lastIndexOf(" · ");
  while (end > 0 && end >= floor) {
    lines.push(meta.slice(0, end));
    end = meta.lastIndexOf(" · ", end - 1);
  }
  return lines;
}

/** The meta's room on a row's second line: at most half of it. */
function halfTheLine(box: HTMLElement): number {
  return observedElementWidth(box.parentElement) / 2;
}
function watchMetaRoom(box: HTMLElement) {
  return [box.parentElement];
}

/**
 * "Select all"'s room: the bar's free region (it grows from nothing, so its
 * width never depends on the label in it), less the button's padding and
 * border. Not the button: the button is as wide as the label it holds.
 */
function selectAllRegion(box: HTMLElement): HTMLElement | null {
  return box.closest<HTMLElement>("[data-select-all-room]");
}
function selectAllRoom(box: HTMLElement): number {
  const region = selectAllRegion(box);
  return region ? region.clientWidth - 18 : 0;
}
function watchSelectAllRoom(box: HTMLElement) {
  return [selectAllRegion(box)];
}

/** The default id list rows point at when rendered outside `ListDetailLayout`. */
export const LIST_DETAIL_REGION_ID = "list-detail";

const ListDetailRegionIdContext = createContext<string>(LIST_DETAIL_REGION_ID);

/** The id of the nearest `ListDetailLayout`'s details region (unique per mounted layout). */
export function useListDetailRegionId(): string {
  return useContext(ListDetailRegionIdContext);
}

function isInHiddenKeptRoute(node: Element | null): boolean {
  return node?.closest('[data-kept-route="hidden"]') !== null && node !== null;
}

function hasVisibleModal(): boolean {
  for (const modal of document.querySelectorAll('[aria-modal="true"]')) {
    if (!modal.closest('[data-kept-route="hidden"]')) return true;
  }
  return false;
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
  const overAssistant = useSheetOverAssistant({
    enabled:
      (props.sheetOverAssistant ?? false) &&
      (props.sheetAlways ?? false) &&
      (props.sheet?.open ?? false),
    panelRef,
  });
  useSheetFocus({
    open: props.sheet?.open ?? false,
    always: props.sheetAlways ?? false,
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
    const always = props.sheetAlways ?? false;
    return (
      <ListDetailRegionIdContext.Provider value={detailId}>
        <DetailSheetForcedContext.Provider value={always}>
          <div
            className={cn(
              "relative grid min-h-72 flex-1 grid-rows-[minmax(0,1fr)] gap-4 split:h-full",
              always ? "h-full grid-cols-[minmax(0,1fr)]" : columns,
            )}
            data-application-list-state={applicationStateJson}
            data-detail-sheet={props.sheet.open ? "open" : "closed"}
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
                always
                  ? props.sheet.open
                    ? "absolute inset-0 z-20 overflow-hidden rounded-(--radius-panel) bg-(--background) shadow-lg"
                    : "hidden"
                  : props.sheet.open
                    ? "stacked:absolute stacked:inset-0 stacked:z-20 stacked:overflow-hidden stacked:rounded-(--radius-panel) stacked:bg-(--background) stacked:shadow-lg"
                    : "stacked:hidden",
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

/** Whether a details panel lies over its list right now (sheet mode). */
export function sheetCoversList(panel: HTMLElement): boolean {
  const { position } = getComputedStyle(panel);
  return position === "absolute" || position === "fixed";
}

/** The sheet's distance from the window's right edge when it spans the chat. */
const SHEET_OVER_ASSISTANT_GUTTER = 16;

/**
 * While `enabled` and the assistant is docked, the sheet's box: the layout's
 * own top, left and height, reaching across the chat to the window's right
 * gutter. `<html data-reading-over-assistant>` hides the chat panel under it
 * (styles/globals.css), so nothing behind the sheet takes Tab or a click.
 * The person docking, undocking or reopening the assistant while the sheet
 * is open is a request to see it: the sheet goes back to the main column.
 */
function useSheetOverAssistant(props: {
  enabled: boolean;
  panelRef: { current: HTMLDivElement | null };
}): CSSProperties | null {
  const { enabled, panelRef } = props;
  const visibility = useContext(KeptRouteVisibilityContext);
  const [box, setBox] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    const html = document.documentElement;
    const root = panelRef.current?.parentElement;
    if (!enabled || !root) {
      setBox(null);
      return undefined;
    }
    let cleanupShown: (() => void) | null = null;
    const stop = () => {
      cleanupShown?.();
      cleanupShown = null;
    };
    const start = () => {
      const docked = () =>
        html.getAttribute("data-assistant-sidebar") === "docked";
      if (!docked()) {
        setBox(null);
        return;
      }
      const measure = () => {
        const rect = root.getBoundingClientRect();
        setBox({
          position: "fixed",
          left: rect.left,
          top: rect.top,
          height: rect.height,
          width: Math.max(
            rect.width,
            window.innerWidth - rect.left - SHEET_OVER_ASSISTANT_GUTTER,
          ),
          zIndex: 30,
        });
      };
      measure();
      html.setAttribute("data-reading-over-assistant", "");
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        html.removeAttribute("data-reading-over-assistant");
        setBox(null);
      };
      const changes = new MutationObserver(release);
      changes.observe(html, {
        attributeFilter: ["data-assistant-sidebar"],
        attributes: true,
      });
      const resize =
        typeof ResizeObserver === "undefined"
          ? null
          : new ResizeObserver(() => {
              if (!released) measure();
            });
      resize?.observe(root);
      const onResize = () => {
        if (!released) measure();
      };
      window.addEventListener("resize", onResize);
      cleanupShown = () => {
        changes.disconnect();
        resize?.disconnect();
        window.removeEventListener("resize", onResize);
        html.removeAttribute("data-reading-over-assistant");
        setBox(null);
      };
    };
    const syncVisibility = () => {
      if (visibility.isHidden() || isInHiddenKeptRoute(root)) stop();
      else if (!cleanupShown) start();
    };
    syncVisibility();
    const unsubscribe = visibility.subscribe(syncVisibility);
    return () => {
      unsubscribe();
      stop();
    };
  }, [enabled, panelRef, visibility]);
  return box;
}

/** Whether `node` is drawn: neither it nor an ancestor up to `root` is `display: none`. */
function isDrawn(node: Element, root: Element): boolean {
  if (!root.isConnected) return false;
  for (let at: Element | null = node; at; at = at.parentElement) {
    if (getComputedStyle(at).display === "none") return false;
    if (at === root) return true;
  }
  return true;
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/**
 * While a details sheet covers the list (stacked, or a screen that reads its
 * details in a sheet), the list is inert, so Tab and a screen reader cannot
 * wander into rows nobody can see, and focus moves into the sheet (its Back
 * button). Escape anywhere in the sheet puts it away (a field leaves the
 * field first, an open menu closes first). When the sheet goes away, focus
 * returns to the open row, which is still chosen and in view.
 *
 * The layout can leave sheet mode with the sheet still open: the window
 * widens, the assistant undocks, the screen's details fit beside the list
 * again. The details then sit beside the list, so the sheet is put away and
 * the list takes clicks again (it stayed inert, and its rows could not be
 * clicked); focus stays where it was, in details that are still shown.
 */
function useSheetFocus(props: {
  open: boolean;
  always: boolean;
  onClose: (() => void) | undefined;
  listRef: { current: HTMLDivElement | null };
  panelRef: { current: HTMLDivElement | null };
}) {
  const { open, always, listRef, panelRef } = props;
  const visibility = useContext(KeptRouteVisibilityContext);
  const onClose = useRef(props.onClose);
  onClose.current = props.onClose;
  // Set when the sheet goes away with focus in it (see below).
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    const list = listRef.current;
    const panel = panelRef.current;
    if (!open || !list || !panel) return undefined;
    let cleanupActive: ((hiding: boolean) => void) | null = null;
    const stop = (hiding: boolean) => {
      cleanupActive?.(hiding);
      cleanupActive = null;
    };
    const start = () => {
      let covering = false;
      // Whether focus belongs in the sheet: it was put there (or there was
      // nothing to put it on yet) and the person has not moved it elsewhere.
      let holding = false;
      const sheetTarget = () =>
        panel.querySelector<HTMLElement>("[data-detail-sheet-back] button") ??
        panel.querySelector<HTMLElement>(
          "button:not([disabled]), [href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
        );
      const sync = () => {
        if (visibility.isHidden() || isInHiddenKeptRoute(panel)) return;
        const now = sheetCoversList(panel);
        list.inert = now;
        if (!now) {
          // `covering` stays as it was, so the cleanup hands focus on.
          onClose.current?.();
          return;
        }
        if (!covering && !panel.contains(document.activeElement)) {
          holding = true;
          sheetTarget()?.focus({ preventScroll: true });
        }
        covering = true;
      };
      sync();
      // The sheet's contents can change under focus: a loading pane (no Back
      // yet, or its own Back) gives way to the details, which brings a new
      // Back. Focus that fell to the page with it goes to the new Back, so
      // opening a sheet always ends on "Back to the list", never on body.
      const onFocusIn = (event: FocusEvent) => {
        holding = event.target instanceof Node && panel.contains(event.target);
      };
      document.addEventListener("focusin", onFocusIn, true);
      const contents = new MutationObserver(() => {
        if (
          !covering ||
          !holding ||
          visibility.isHidden() ||
          isInHiddenKeptRoute(panel)
        )
          return;
        const focused = document.activeElement;
        // Chromium can leave the clicked row focused until the next frame
        // after it becomes inert. Fast details can arrive before that blur.
        if (focused && focused !== document.body && !list.contains(focused))
          return;
        sheetTarget()?.focus({ preventScroll: true });
      });
      contents.observe(panel, { childList: true, subtree: true });
      // Capture, so the list's own Escape (leave select mode) waits its turn.
      const onKey = (event: KeyboardEvent) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          !covering ||
          visibility.isHidden() ||
          isInHiddenKeptRoute(panel)
        )
          return;
        const target = event.target;
        const loose =
          target === null ||
          target === document.body ||
          target === document.documentElement;
        // Only this sheet's own Escape: a kept screen's sheet hidden behind
        // another screen, or the docked assistant, is left alone.
        if (
          loose
            ? panel.getClientRects().length === 0
            : !(target instanceof Node && panel.contains(target))
        )
          return;
        if (isTypingTarget(target)) return;
        if (
          target instanceof HTMLElement &&
          (target.closest("[role='menu'], [role='listbox'], [role='menubar']") ||
            target.getAttribute("aria-expanded") === "true")
        )
          return;
        if (hasVisibleModal()) return;
        event.preventDefault();
        event.stopPropagation();
        onClose.current?.();
      };
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("resize", sync);
      // Docking the assistant changes the layout without resizing the window.
      const docking = new MutationObserver(sync);
      docking.observe(document.documentElement, {
        attributeFilter: ["data-assistant-sidebar"],
        attributes: true,
      });
      cleanupActive = (hiding: boolean) => {
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("resize", sync);
        document.removeEventListener("focusin", onFocusIn, true);
        contents.disconnect();
        docking.disconnect();
        list.inert = false;
        if (hiding || !covering) return;
        const focused = document.activeElement;
        // Focus on a control that went with the sheet (its Back button, or
        // the whole sheet) returns to the open row; details still shown
        // beside the list keep it.
        const lost =
          focused === null ||
          focused === document.body ||
          (panel.contains(focused) && !isDrawn(focused, panel));
        if (lost || (panel.contains(focused) && sheetCoversList(panel)))
          returnFocus.current = true;
      };
    };
    const syncVisibility = () => {
      if (visibility.isHidden() || isInHiddenKeptRoute(panel)) stop(true);
      else if (!cleanupActive) start();
    };
    syncVisibility();
    const unsubscribe = visibility.subscribe(syncVisibility);
    return () => {
      unsubscribe();
      stop(visibility.isHidden() || isInHiddenKeptRoute(panel));
    };
  }, [open, always, listRef, panelRef, visibility]);
  // After the commit: React puts focus back where it was before a commit's
  // DOM changes, which undid focus moved in the cleanup above.
  useLayoutEffect(() => {
    if (!returnFocus.current) return;
    returnFocus.current = false;
    const list = listRef.current;
    if (!list || visibility.isHidden() || isInHiddenKeptRoute(list)) return;
    list
      .querySelector<HTMLElement>(
        "[data-list-row-id] [aria-controls][tabindex='0']",
      )
      ?.focus({ preventScroll: true });
  });
}

/**
 * Whether the list around a row is in select mode, read when a row is
 * pressed. A stable getter, so entering the mode re-renders no row: the tick
 * boxes and the room for them come from the pane's `data-selecting`.
 */
const ListModeContext = createContext<{ isSelecting: () => boolean }>({
  isSelecting: () => false,
});

/**
 * What pressing a row does. Outside select mode a press opens the row;
 * Shift (a range) or Cmd/Ctrl ticks it instead and starts select mode. In
 * select mode every press only ticks: the open row, its details (or the
 * sheet over the list) and keyboard focus stay where they are, so ticking
 * ten rows never replaces what the person is reading ten times. J/K still
 * move the open row, and Done (or Escape) goes back to opening on a press.
 */
export function useRowPress(
  id: number,
  onActivate: (id: number) => void,
  onToggle: (id: number, shiftKey: boolean) => void,
) {
  const mode = useContext(ListModeContext);
  const ticks = (event: MouseEvent) =>
    event.shiftKey || event.metaKey || event.ctrlKey || mode.isSelecting();
  return {
    // A ticking press keeps focus where it was (and Shift+click would
    // otherwise select the text between two rows).
    onMouseDown: (event: MouseEvent) => {
      if (ticks(event)) event.preventDefault();
    },
    onClick: (event: MouseEvent) => {
      if (ticks(event)) onToggle(id, event.shiftKey);
      else onActivate(id);
    },
  };
}

/**
 * A row's left padding: 16px, and 44px in select mode so the tick box has
 * the row's leading slot. The text moves once, over 160ms, when the mode
 * starts or ends; never when a row is ticked.
 */
export const LIST_ROW_SELECT_PAD_CLASS =
  "transition-[padding-left] duration-(--duration-base) ease-(--ease-standard) group-data-[selecting=true]/list:pl-11";

/**
 * A compact pane (`ListPane compact`, Find jobs only): the same row box, type
 * and controls, 6px above and below and 2px between the title and meta lines
 * instead of 12px and 6px. Read from the pane's `data-density`, so no row
 * re-renders for it and Shortlisted and Applications keep their rhythm.
 */
const LIST_ROW_COMPACT_PAD_CLASS = "group-data-[density=compact]/list:py-1.5";
const LIST_ROW_COMPACT_LINES_CLASS =
  "group-data-[density=compact]/list:gap-0.5";

const LIST_ROW_CHECK_TOP_CLASS =
  "invisible absolute inset-y-0 left-0 z-20 flex w-11 cursor-pointer justify-center opacity-0 transition-[opacity,visibility] duration-(--duration-base) ease-(--ease-standard) group-data-[selecting=true]/list:visible group-data-[selecting=true]/list:opacity-100 items-start pt-4 group-data-[density=compact]/list:pt-2.5";
const LIST_ROW_CHECK_CENTER_CLASS =
  "invisible absolute inset-y-0 left-0 z-20 flex w-11 cursor-pointer justify-center opacity-0 transition-[opacity,visibility] duration-(--duration-base) ease-(--ease-standard) group-data-[selecting=true]/list:visible group-data-[selecting=true]/list:opacity-100 items-center";

const LIST_ROW_BUTTON_CLASS = cn(
  jobFinderListRowClassName,
  LIST_ROW_SELECT_PAD_CLASS,
  LIST_ROW_COMPACT_PAD_CLASS,
);
const LIST_ROW_LINES_CLASS = cn(
  jobFinderListRowLinesClassName,
  LIST_ROW_COMPACT_LINES_CLASS,
);
const LIST_ROW_META_FLEX_CLASS = cn(jobFinderListRowMetaClassName, "flex-1");
const LIST_ROW_META_MIN_CLASS = cn(jobFinderListRowMetaClassName, "min-h-[1lh]");
const LIST_ROW_STATUS_CLASS = cn(
  jobFinderListRowStatusClassName,
  "flex-1 text-foreground-soft",
);
const LIST_ROW_LI_WINDOWED_CLASS = "relative min-w-0 [contain:layout_style]";
const LIST_ROW_LI_FLOW_CLASS = "relative min-w-0";
const LIST_REGION_WINDOWED_CLASS = "m-0 block list-none p-0 [contain:layout_style]";

type ListRowTransitionHandler = (
  targetId: number,
  options?: { skipScroll?: boolean },
) => void;

// Mounted `ListPane` instances register their `<ul>` so keyboard navigation
// (`j`/`k`) and row triage (`s`/`h`) can adjust scroll and move focus onto the
// already-mounted target row BEFORE React mutates `tabIndex`, deletes the
// focused `<li>`, or updates the detail pane. That avoids:
//  - Blink's `:focus-within` drop + re-add style recalc across the whole list
//    when a focused row is removed from the DOM on `s`/`h`;
//  - `setValueForKnownAttribute` forced reflow when `tabIndex` changes on the
//    currently focused row;
//  - post-commit `scrollTop` / `focus()` forced layouts flushing dirty detail
//    pane DOM inside the synchronous `keydown` handler.
const listRowTransitions = new WeakMap<
  HTMLUListElement,
  ListRowTransitionHandler
>();

function moveRowFocus(next: HTMLElement, focused: HTMLElement): void {
  // Sync roving tabindex before moving focus so React's subsequent commit sees
  // matching attribute values and skips Blink's UpdateFocusable forced reflow.
  if (next.getAttribute("tabindex") !== "0") {
    next.setAttribute("tabindex", "0");
  }
  next.focus({ preventScroll: true });
  if (focused.getAttribute("tabindex") === "0") {
    focused.setAttribute("tabindex", "-1");
  }
}

/**
 * Prepares a visible list for an upcoming `activeId` change triggered from
 * keyboard navigation or triage, while style and layout are still clean.
 * Leaves focus untouched when keyboard focus is outside the list rows.
 */
export function prepareListRowTransition(
  targetId: number | null,
  options?: { skipScroll?: boolean },
): void {
  if (targetId === null || typeof document === "undefined") return;
  const focused = document.activeElement;
  if (!(focused instanceof HTMLElement)) return;
  const activeRow = focused.closest("[data-list-row-id]");
  if (!activeRow || isInHiddenKeptRoute(activeRow)) return;
  const list = activeRow.closest("ul");
  if (!list) return;
  const handler = listRowTransitions.get(list);
  if (handler) {
    handler(targetId, options);
    return;
  }
  const next = list.querySelector<HTMLElement>(
    `[data-list-row-id="${targetId}"]:not([data-exiting]) [aria-controls]`,
  );
  if (next && next !== focused) moveRowFocus(next, focused);
}

/**
 * A row's tick box, in the leading slot it gets in select mode. Hidden (and
 * out of reach) outside the mode; its whole 44px strip is the click target.
 * It sits above the row (z-20), which rises to z-10 when focused, so the open
 * row's tint never covers its own box.
 *
 * Uses a plain checkbox button rather than Radix's form-aware primitive so
 * mounting newly scrolled or triaged rows never mounts/unmounts a hidden
 * bubble `<input>` or attaches a per-row `ResizeObserver`.
 */
export const ListRowCheck = memo(function ListRowCheck(props: {
  id: number;
  label: string;
  checked: boolean;
  onToggle: (id: number, shiftKey: boolean) => void;
  align?: "top" | "center";
}) {
  return (
    <div
      className={
        props.align === "center"
          ? LIST_ROW_CHECK_CENTER_CLASS
          : LIST_ROW_CHECK_TOP_CLASS
      }
      data-list-row-check
      onClick={(event) => {
        if (event.target === event.currentTarget)
          props.onToggle(props.id, event.shiftKey);
      }}
      onMouseDown={(event) => {
        if (event.shiftKey) event.preventDefault();
      }}
    >
      <button
        aria-checked={props.checked}
        aria-label={`Select ${props.label}`}
        className={checkboxTargetClassName}
        data-slot="checkbox"
        data-state={props.checked ? "checked" : "unchecked"}
        onClick={(event) => {
          event.preventDefault();
          props.onToggle(props.id, event.shiftKey);
        }}
        role="checkbox"
        // X and Space tick the open row; fifty boxes in the tab order would
        // bury the toolbar.
        tabIndex={-1}
        type="button"
      >
        <CheckboxBox checked={props.checked} />
      </button>
    </div>
  );
});

const ListRowBody = memo(function ListRowBody(props: {
  title: string;
  badge?: ReactNode;
  titleLead?: ReactNode;
  meta: string;
  metaMinimum?: string | undefined;
  metaReason?: string | undefined;
  metaReasonShort?: string | null | undefined;
  metaTrailing?: ReactNode;
  status?: ReactNode;
  trailing?: ReactNode;
}) {
  const metaCandidates = useMemo(
    () =>
      props.metaReason ? metaLines(props.meta, props.metaMinimum) : null,
    [props.meta, props.metaMinimum, props.metaReason],
  );
  const reasonCandidates = useMemo(
    () =>
      props.metaReason
        ? reasonLines(props.metaReason, props.metaReasonShort)
        : null,
    [props.metaReason, props.metaReasonShort],
  );
  const initialReasonRoom = useMemo(
    () =>
      metaCandidates
        ? () =>
            estimateRemainingFitRoom(
              halfTheLine,
              metaCandidates,
              jobFinderListRowMetaClassName,
            )
        : undefined,
    [metaCandidates],
  );
  return (
    <div className={LIST_ROW_LINES_CLASS}>
      <div className={jobFinderListRowTitleLineClassName}>
        {props.titleLead ? (
          <span className="flex min-w-0 items-center gap-2">
            {props.titleLead}
            <strong
              className={jobFinderListRowTitleClassName}
              title={props.title}
            >
              {props.title}
            </strong>
          </span>
        ) : (
          <strong
            className={jobFinderListRowTitleClassName}
            title={props.title}
          >
            {props.title}
          </strong>
        )}
        {props.badge ? (
          <div className={jobFinderListRowBadgeSlotClassName}>{props.badge}</div>
        ) : null}
      </div>
      {props.metaReason ? (
        <div className="flex min-h-[1lh] min-w-0 items-baseline gap-3 text-(length:--text-small)">
          <span
            className="flex min-w-0 flex-1 items-baseline"
            title={`${props.meta} · ${props.metaReason}`}
          >
            {/* Drop the place first. If even the employer needs more
                than half the line, give it priority over the reason.
                Leave space to measure the reason again on resize. */}
            <FitText
              boxClassName="max-w-1/2 shrink-0 data-[fit-overflow]:max-w-[calc(100%-1.5rem)]"
              candidates={metaCandidates!}
              className={jobFinderListRowMetaClassName}
              keepShortest
              room={halfTheLine}
              title={null}
              watch={watchMetaRoom}
            />
            <span
              aria-hidden="true"
              className="shrink-0 px-1 text-foreground-soft [&:has(+[data-fit-none])]:invisible"
            >
              ·
            </span>
            <FitText
              candidates={reasonCandidates!}
              className={jobFinderListRowMetaClassName}
              initialRoom={initialReasonRoom}
              title={null}
            />
          </span>
          {props.metaTrailing}
        </div>
      ) : props.metaTrailing ? (
        <div className="flex min-h-[1lh] min-w-0 items-baseline gap-3 text-(length:--text-small)">
          <ListRowMeta className={LIST_ROW_META_FLEX_CLASS} meta={props.meta} />
          {props.metaTrailing}
        </div>
      ) : props.meta ? (
        <ListRowMeta className={LIST_ROW_META_MIN_CLASS} meta={props.meta} />
      ) : null}
      {props.status !== undefined || props.trailing !== undefined ? (
        <div className="flex min-h-6 min-w-0 items-center gap-3 leading-5">
          <span className={LIST_ROW_STATUS_CLASS}>{props.status}</span>
          {props.trailing ? (
            <span className="inline-flex shrink-0 items-center text-(length:--text-small) text-foreground-soft">
              {props.trailing}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

const ListRowButton = memo(function ListRowButton(props: {
  id: number;
  detailId: string;
  name: string;
  active: boolean;
  checked: boolean;
  onActivate: (id: number) => void;
  onToggle: (id: number, shiftKey: boolean) => void;
  body: ReactNode;
}) {
  const press = useRowPress(props.id, props.onActivate, props.onToggle);
  return (
    <SelectableRow
      aria-controls={props.detailId}
      aria-label={props.name}
      className={LIST_ROW_BUTTON_CLASS}
      onClick={press.onClick}
      onMouseDown={press.onMouseDown}
      selected={props.active}
      checked={props.checked}
    >
      {props.body}
    </SelectableRow>
  );
});

/**
 * One row: title (with one badge slot), meta and status lines. Selection
 * never changes the row's size, and an empty meta or status line keeps its
 * height, so every row of a windowed list is the same height. A list that
 * passes neither `status` nor `trailing` draws two lines: title and meta.
 */
export const ListRowFrame = memo(function ListRowFrame(
  props: ListRowState & {
    id: number;
    title: string;
    onActivate: (id: number) => void;
    onToggle: (id: number, shiftKey: boolean) => void;
    /** Trailing on the title line: a score, a status badge. */
    badge?: ReactNode;
    /** Before the title, decorative: a job site's own icon. */
    titleLead?: ReactNode;
    /** Under the title: employer, place. */
    meta: string;
    /** Keep this prefix together when dropping location and work mode. */
    metaMinimum?: string | undefined;
    /** Why it fits. A long employer can take extra room before this. */
    metaReason?: string | undefined;
    /** The reason in a few words, for a narrow row (a job's `fitShort`). */
    metaReasonShort?: string | null | undefined;
    /** Right end of the meta line, quiet: an age. */
    metaTrailing?: ReactNode;
    /** Third line: why it fits, what it is waiting on. */
    status?: ReactNode;
    /** Right end of the third line: dates, sources. */
    trailing?: ReactNode;
    /**
     * What the row's badge, status and trailing say, in words, for its
     * accessible name (they may be marks or elements). The name is built
     * from these and the title, meta and reason, never read off the drawn
     * text, so it is the same at every width and in select mode.
     */
    nameParts?: {
      badge?: string | null | undefined;
      status?: string | null | undefined;
      trailing?: string | null | undefined;
    };
  },
) {
  const detailId = useListDetailRegionId();
  const badgeName = props.nameParts?.badge;
  const statusName =
    props.nameParts?.status ??
    (typeof props.status === "string" ? props.status : null);
  const trailingName =
    props.nameParts?.trailing ??
    (typeof props.trailing === "string" ? props.trailing : null);
  const name = useMemo(
    () =>
      rowName({
        title: props.title,
        badge: badgeName,
        meta: props.meta,
        reason: props.metaReason,
        status: statusName,
        trailing: trailingName,
      }),
    [props.title, badgeName, props.meta, props.metaReason, statusName, trailingName],
  );
  const body = useMemo(
    () => (
      <ListRowBody
        badge={props.badge}
        meta={props.meta}
        metaMinimum={props.metaMinimum}
        metaReason={props.metaReason}
        metaReasonShort={props.metaReasonShort}
        metaTrailing={props.metaTrailing}
        status={props.status}
        title={props.title}
        titleLead={props.titleLead}
        trailing={props.trailing}
      />
    ),
    [
      props.badge,
      props.meta,
      props.metaMinimum,
      props.metaReason,
      props.metaReasonShort,
      props.metaTrailing,
      props.status,
      props.title,
      props.titleLead,
      props.trailing,
    ],
  );
  const itemRef = useRef<HTMLLIElement | null>(null);
  const { measureRef } = props;
  const setItemRef = useCallback(
    (node: HTMLLIElement | null) => {
      itemRef.current = node;
      measureRef?.(node);
    },
    [measureRef],
  );
  useLayoutEffect(() => {
    const button = itemRef.current?.querySelector<HTMLElement>("[aria-controls]");
    if (!button) return;
    const desired = props.active ? "0" : "-1";
    // Skip redundant setAttribute("tabindex") when `moveRowFocus` already
    // synced roving tabindex before commit: unconditionally calling
    // setAttribute("tabindex", "0") on the currently focused button triggers
    // Blink's UpdateFocusable forced style/layout flush.
    if (button.getAttribute("tabindex") !== desired) {
      button.setAttribute("tabindex", desired);
    }
  }, [props.active]);
  return (
    <li
      className={
        props.index === undefined
          ? LIST_ROW_LI_FLOW_CLASS
          : LIST_ROW_LI_WINDOWED_CLASS
      }
      data-index={props.index}
      data-list-row-id={props.id}
      ref={setItemRef}
      {...listRowPlacement(props)}
    >
      <ListRowCheck
        checked={props.checked}
        id={props.id}
        label={props.title}
        onToggle={props.onToggle}
      />
      <ListRowButton
        active={props.active}
        body={body}
        checked={props.checked}
        detailId={detailId}
        id={props.id}
        name={name}
        onActivate={props.onActivate}
        onToggle={props.onToggle}
      />
    </li>
  );
});

const SKELETON_WIDTHS = [
  ["w-3/5", "w-2/5", "w-3/4"],
  ["w-1/2", "w-1/3", "w-2/3"],
  ["w-2/3", "w-2/5", "w-1/2"],
  ["w-2/5", "w-1/4", "w-3/5"],
] as const;

/**
 * A loading row laid out line for line like `ListRowFrame`: the same box,
 * padding, divider and line heights, so the rows that replace it land
 * exactly where it was.
 */
export function ListRowSkeleton(props: { index: number; lines?: 2 | 3 }) {
  const [title, meta, status] =
    SKELETON_WIDTHS[props.index % SKELETON_WIDTHS.length]!;
  const lines = props.lines ?? 3;
  return (
    <li aria-hidden="true" className="min-w-0" data-list-row-skeleton>
      <div
        className={cn(
          jobFinderListRowClassName,
          LIST_ROW_COMPACT_PAD_CLASS,
          "border-solid group-data-[selecting=true]/list:pl-11",
        )}
      >
        <div className={LIST_ROW_LINES_CLASS}>
          <div className={jobFinderListRowTitleLineClassName}>
            <div className="flex min-h-[1lh] min-w-0 flex-1 items-center text-(length:--text-heading-3)">
              <span className={cn("skeleton block h-[0.75em]", title)} />
            </div>
            <span className="skeleton block h-5 w-16 shrink-0 self-center" />
          </div>
          <div className="flex min-h-[1lh] items-center text-(length:--text-small)">
            <span
              className={cn(
                "skeleton block h-[0.8em]",
                lines === 2 ? status : meta,
              )}
            />
          </div>
          {lines === 3 ? (
            <div className="flex min-h-5 items-center gap-3 leading-5">
              <span className={cn("skeleton block h-3", status)} />
              <span className="skeleton ml-auto block h-3 w-20" />
            </div>
          ) : null}
        </div>
      </div>
    </li>
  );
}

export interface ListRowState {
  active: boolean;
  checked: boolean;
  /** True for the final row in the list, so flush bottom corners drop the duplicate hairline. */
  last?: boolean | undefined;
  /** In a windowed list: the row's place, its offset and the list's size. */
  index?: number | undefined;
  top?: number | undefined;
  setSize?: number | undefined;
  /** In a variable-height windowed list: measures this row's actual height. */
  measureRef?: ((node: HTMLLIElement | null) => void) | undefined;
  /** A row that just left the list, drawn while it fades and collapses. */
  exiting?: boolean | undefined;
  /**
   * In a windowed list, just after rows left or came back: where this row
   * was drawn before (it slides from there to its place), or that it is new
   * at its place (it fades in once the rows around it have moved).
   */
  motion?: RowMotionState | undefined;
}

/** How one row of a windowed list moves when rows leave or come back. */
export type RowMotionState =
  | { kind: "move"; from: number; generation: number }
  | { kind: "enter" };

/**
 * Where a row of a windowed list sits: placed at its offset, and numbered for
 * assistive tech, which sees only the rows in the window. Nothing for a list
 * that renders every row. A leaving row is marked so it fades out unseen by
 * assistive tech.
 */
export function listRowPlacement(state: ListRowState): {
  style?: CSSProperties;
  "aria-posinset"?: number;
  "aria-setsize"?: number | undefined;
  "aria-hidden"?: true;
  "data-exiting"?: "";
  "data-list-last-row"?: "";
  "data-row-moving"?: "a" | "b";
  "data-row-entering"?: "";
} {
  const exiting = state.exiting
    ? ({ "aria-hidden": true, "data-exiting": "" } as const)
    : {};
  const last =
    state.last && !state.exiting
      ? ({ "data-list-last-row": "" } as const)
      : {};
  if (state.index === undefined || state.top === undefined)
    return { ...exiting, ...last };
  const motion = state.motion;
  return {
    ...exiting,
    ...last,
    ...(motion?.kind === "move"
      ? // Two names, so a second change restarts the slide.
        { "data-row-moving": motion.generation % 2 === 0 ? "a" : "b" }
      : motion?.kind === "enter"
        ? { "data-row-entering": "" }
        : {}),
    style: {
      position: "absolute",
      top: 0,
      left: 0,
      width: "100%",
      transform: `translateY(${state.top}px)`,
      ...(motion?.kind === "move"
        ? ({ "--row-from": `${motion.from}px` } as CSSProperties)
        : {}),
    },
    ...(state.exiting
      ? {}
      : { "aria-posinset": state.index + 1, "aria-setsize": state.setSize }),
  };
}

/** A row's height before the first one is measured. */
const ROW_HEIGHT = 92;
/** Rows drawn past each end of the window. */
const OVERSCAN = 6;
/** Skeleton rows while a list loads: enough to fill a tall pane. */
const SKELETON_ROWS = 8;
/** How long a leaving row stays drawn: the 160ms exit plus a frame. */
const EXIT_MS = 200;
/** More rows than this leaving at once just go. */
const MAX_EXITING = 40;
/** More rows than this moving at once in a windowed list snap instead of sliding. */
const MAX_WINDOWED_MOTION_ROWS = 3;
/** Suppress row slide & auto-scroll for this long after user wheel/touch scroll. */
const WHEEL_SUPPRESS_MS = 1000;
/** Freeze background row reorders while actively wheel-scrolling, flushing once scroll pauses. */
const WHEEL_FREEZE_MS = 400;

function isPureRowAppend<Row extends { id: number }>(prev: readonly Row[], next: readonly Row[]): boolean {
  return next.length > prev.length && prev.every((row, i) => row.id === next[i]!.id);
}

interface ExitingRow<Row> {
  row: Row;
  /** Its place in the rows before it left. */
  index: number;
}

const EMPTY_EXITING: never[] = [];
const EMPTY_MOTION: ReadonlyMap<number, RowMotionState> = new Map();

/**
 * Rows that just left the list (hidden, shortlisted, approved), kept for one
 * short fade while the rows below close the gap. Windowed lists only
 * animate the remaining rows. With Reduce Motion neither set needs a timer.
 */
function useExitingRows<Row extends { id: number }>(
  rows: readonly Row[],
  loading: boolean,
  windowed: boolean,
  listKey: string,
): readonly ExitingRow<Row>[] {
  const [state, setState] = useState<{
    rows: readonly Row[];
    exiting: ExitingRow<Row>[];
    listKey: string;
  }>({ rows, exiting: [], listKey });
  if (windowed && state.exiting.length === 0) {
    // Windowed lists never render exiting rows; avoid calling setState during
    // render on every row removal/update.
  } else if (
    state.listKey !== listKey ||
    (state.rows !== rows && (windowed || !prefersMotion()))
  ) {
    // Another list (a tab, a filter): its rows did not leave this one, and
    // its empty state shows at once (a To review row never fades out over
    // an empty Approved list).
    setState({ rows, exiting: [], listKey });
  } else if (state.rows !== rows) {
    const still = new Set(rows.map((row) => row.id));
    const left = loading
      ? []
      : state.rows.flatMap((row, index) => {
          if (still.has(row.id)) return [];
          return [{ row, index }];
        });
    const kept = state.exiting.filter((entry) => !still.has(entry.row.id));
    setState({
      rows,
      listKey,
      exiting:
        left.length > 0 && left.length <= MAX_EXITING
          ? [...kept, ...left]
          : // The same leaving rows keep the same array, so a refresh
            // while they fade does not restart their timer (rows that
            // refresh faster than the fade would never leave).
            kept.length === state.exiting.length
            ? state.exiting
            : kept,
    });
  }
  const exiting = windowed ? EMPTY_EXITING : state.exiting;
  useEffect(() => {
    if (exiting.length === 0) return undefined;
    const timer = window.setTimeout(
      () => setState((current) => ({ ...current, exiting: [] })),
      EXIT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [exiting]);
  return exiting;
}

/**
 * How the rows of a windowed list move when some leave (Hide, Shortlist,
 * Approve) or come back (Undo). A windowed row is placed at an offset, so a
 * leaving row cannot fold away in the flow: drawn at its old offset it
 * printed over the row sliding into that place, and a returning row printed
 * over the row still sliding out of its place. Instead the leaving row is
 * not drawn, every row that stays slides from where it was to its new
 * place (they keep their order, so no two ever share a slot), and a row
 * that comes back fades in only once the rows around it have moved.
 * Nothing moves for a new list, more rows arriving at the end, a re-sort or
 * a change of more than `MAX_EXITING` rows.
 */
function useRowMotion<Row extends { id: number }>(
  rows: readonly Row[],
  loading: boolean,
  windowed: boolean,
  drawnTops: { current: ReadonlyMap<number, number> },
  visibleRange: { current: { start: number; end: number } },
  lastUserWheelAt: { current: number },
  scrollRef: { current: HTMLDivElement | null },
  rowHeight: number,
  variableRowHeight: boolean,
  listKey: string,
): ReadonlyMap<number, RowMotionState> {
  const prevRef = useRef<{
    rows: readonly Row[];
    motion: ReadonlyMap<number, RowMotionState>;
    generation: number;
    listKey: string;
    rowHeight: number;
  }>({ rows, motion: EMPTY_MOTION, generation: 0, listKey, rowHeight });
  const [clearedGen, setClearedGen] = useState(0);

  const computed = useMemo(() => {
    const prev = prevRef.current;
    const wheeling =
      performance.now() - lastUserWheelAt.current < WHEEL_SUPPRESS_MS;
    if (
      prev.listKey !== listKey ||
      prev.rowHeight !== rowHeight ||
      (prev.motion.size > 0 && wheeling) ||
      (prev.rows !== rows && (!windowed || loading || !prefersMotion() || wheeling))
    ) {
      return { rows, motion: EMPTY_MOTION, generation: prev.generation + 1, listKey, rowHeight };
    }
    if (prev.rows === rows) return prev;

    const before = new Map<number, number>();
    for (let i = 0; i < prev.rows.length; i += 1) before.set(prev.rows[i]!.id, i);
    const still = new Set<number>();
    for (let i = 0; i < rows.length; i += 1) still.add(rows[i]!.id);
    let left = 0;
    for (let i = 0; i < prev.rows.length; i += 1) {
      if (!still.has(prev.rows[i]!.id)) left += 1;
    }
    let returned = 0;
    let ordered = true;
    let last = -1;
    for (let i = 0; i < rows.length; i += 1) {
      const was = before.get(rows[i]!.id);
      if (was === undefined) {
        if (i < prev.rows.length) returned += 1;
        continue;
      }
      if (was < last) ordered = false;
      last = was;
    }
    // The store can confirm a hide or shortlist while the rows are still
    // sliding. A refresh or an append leaves every existing slot intact.
    if (ordered && left === 0 && returned === 0) return { ...prev, rows };
    const generation = prev.generation + 1;
    const motion = new Map<number, RowMotionState>();
    // Animate only pure single-direction small moves (Shortlist/Hide or Undo
    // of 1–3 rows). Background Search/Fit refreshes swap rows in and out,
    // reorder, or shift bulk batches and must snap cleanly to item.start.
    const singleDirection = (left > 0) !== (returned > 0);
    const { start: visStart, end: visEnd } = visibleRange.current;
    const hasVisibleRange = visEnd > visStart;
    const maxShift = hasVisibleRange
      ? Math.min(MAX_WINDOWED_MOTION_ROWS, Math.max(1, visEnd - visStart - 1))
      : MAX_WINDOWED_MOTION_ROWS;
    if (ordered && singleDirection && left <= maxShift && returned <= maxShift) {
      const tops = drawnTops.current;
      const bandStart = hasVisibleRange ? Math.max(0, visStart - OVERSCAN) : 0;
      const bandEnd = hasVisibleRange ? Math.min(rows.length, visEnd + OVERSCAN) : rows.length;
      let coherent = true;
      for (let index = bandStart; index < bandEnd; index += 1) {
        const id = rows[index]!.id;
        const was = before.get(id);
        if (was === undefined) {
          if (index < prev.rows.length && (!hasVisibleRange || (index >= visStart && index < visEnd))) {
            motion.set(id, { kind: "enter" });
          }
          continue;
        }
        if (was === index) continue;
        const drawnTop = tops.get(id);
        const expectedFrom = variableRowHeight ? drawnTop : was * rowHeight;
        if (
          expectedFrom === undefined ||
          (!variableRowHeight &&
            drawnTop !== undefined &&
            Math.abs(drawnTop - expectedFrom) > 1) ||
          (tops.size > 0 && drawnTop === undefined && hasVisibleRange && index >= visStart && index < visEnd)
        ) {
          coherent = false;
          break;
        }
        motion.set(id, { kind: "move", from: expectedFrom, generation });
      }
      if (!coherent) motion.clear();
    }
    return { rows, motion: motion.size === 0 ? EMPTY_MOTION : motion, generation, listKey, rowHeight };
  }, [rows, loading, windowed, drawnTops, visibleRange, lastUserWheelAt, rowHeight, variableRowHeight, listKey]);

  useLayoutEffect(() => {
    prevRef.current = computed;
  }, [computed]);

  const activeMotion =
    computed.generation <= clearedGen ? EMPTY_MOTION : computed.motion;

  useEffect(() => {
    if (activeMotion.size === 0) return undefined;
    const gen = computed.generation;
    const clear = () =>
      setClearedGen((current) => (current < gen ? gen : current));
    const timer = window.setTimeout(clear, EXIT_MS * 2);
    const scroller = scrollRef.current;
    scroller?.addEventListener("wheel", clear, { passive: true, once: true });
    scroller?.addEventListener("touchmove", clear, { passive: true, once: true });
    return () => {
      window.clearTimeout(timer);
      scroller?.removeEventListener("wheel", clear);
      scroller?.removeEventListener("touchmove", clear);
    };
  }, [activeMotion, computed.generation, scrollRef]);

  return activeMotion;
}

/**
 * The list half of a list screen. Its header has two rows of fixed height:
 * the list's own tools (filter, sort), which stay put in every mode, and a
 * status row that shows the count and a Select button, or, in select mode,
 * the tri-state box, "N selected", "Select all N matching", the list's bulk
 * actions, Clear and Done. Then the rows (or skeleton rows while they load),
 * and more rows as the person scrolls to the end. Rows render through
 * `renderRow`, usually as a `ListRowFrame`.
 */
export function ListPane<Row extends { id: number }>(props: {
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
}) {
  const noun = props.noun ?? "job";
  const initialRowHeight = props.estimatedRowHeight ?? ROW_HEIGHT;
  const variableRowHeight = Boolean(props.variableRowHeight);
  const visibility = useContext(KeptRouteVisibilityContext);
  const sentinel = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const { onLoadMore, hasMore } = props;
  const windowed = props.windowed ?? false;
  const stale = props.stale ?? false;
  const [held, setHeld] = useState({ stale, lists: 0 });
  if (held.stale !== stale)
    setHeld({ stale, lists: held.lists + (stale ? 0 : 1) });
  const listKey = `${props.listKey ?? props.label}#${held.lists}`;
  const lastUserWheelAtRef = useRef(-Infinity);
  const wheelingUntilRef = useRef(-Infinity);
  const wheelFlushTimerRef = useRef<number | null>(null);
  const hasDeferredRowsRef = useRef(false);
  const [, setWheelFlushTick] = useState(0);
  const frozenRowsRef = useRef({
    listKey,
    rows: props.rows,
    activeId: props.activeId,
    selection: props.selection,
  });
  // Defer background reorders while actively wheeling so rows under the cursor
  // never jump mid-scroll; appends, selection, clicks, and list switches flush immediately.
  const prevFrozen = frozenRowsRef.current;
  const freezeRows =
    windowed &&
    performance.now() < wheelingUntilRef.current &&
    prevFrozen.listKey === listKey &&
    prevFrozen.activeId === props.activeId &&
    prevFrozen.selection === props.selection &&
    prevFrozen.rows.length > 0 &&
    props.rows.length > 0 &&
    !props.loading &&
    prevFrozen.rows !== props.rows &&
    !isPureRowAppend(prevFrozen.rows, props.rows);
  const rows = freezeRows ? prevFrozen.rows : props.rows;
  useLayoutEffect(() => {
    hasDeferredRowsRef.current = freezeRows;
    if (!freezeRows) {
      frozenRowsRef.current = {
        listKey,
        rows: props.rows,
        activeId: props.activeId,
        selection: props.selection,
      };
    }
  }, [freezeRows, listKey, props.rows, props.activeId, props.selection]);
  const selecting = isSelecting(props.selection);
  const selectingRef = useRef(selecting);
  selectingRef.current = selecting;
  const mode = useMemo(() => ({ isSelecting: () => selectingRef.current }), []);

  // Rows share one height (each line is cut to one line), taken from the
  // tallest row drawn, so a denser list or a larger font still lines up. It
  // only grows until the window or text size changes. Taking it from the
  // first drawn row flipped it between a shorter and a taller row while
  // scrolling; each flip laid the list out again until React stopped the
  // loop (error #185), and rows taller than the measured one overlapped.
  const [rowHeight, setRowHeight] = useState(initialRowHeight);
  const measured = useRef(0);
  const lastEstimatedRowHeight = useRef(initialRowHeight);
  const lastMeasuredWidth = useRef(0);
  const [remeasureTick, remeasure] = useState(0);
  if (lastEstimatedRowHeight.current !== initialRowHeight) {
    lastEstimatedRowHeight.current = initialRowHeight;
    measured.current = 0;
    if (rowHeight !== initialRowHeight) setRowHeight(initialRowHeight);
  }
  useEffectWhileKeptRouteShown(() => {
    if (!windowed) return undefined;
    const reset = () => {
      measured.current = 0;
      remeasure((n) => n + 1);
    };
    window.addEventListener("resize", reset);
    // The list's own width changes without the window's too: the assistant
    // docks beside it, or a kept list is shown again at a new width. Rows
    // measured at another width would leave gaps (or overlap) at this one.
    const scroller = scrollRef.current;
    const observer =
      scroller && typeof ResizeObserver !== "undefined"
        ? new ResizeObserver((entries) => {
            const next = Math.round(
              entries[0]?.contentRect.width ?? scroller.clientWidth,
            );
            if (next === 0) return;
            if (lastMeasuredWidth.current === 0) {
              lastMeasuredWidth.current = next;
              return;
            }
            if (next === lastMeasuredWidth.current) return;
            lastMeasuredWidth.current = next;
            reset();
          })
        : null;
    if (scroller) {
      const shownWidth = Math.round(scroller.clientWidth);
      if (
        shownWidth > 0 &&
        lastMeasuredWidth.current > 0 &&
        shownWidth !== lastMeasuredWidth.current
      ) {
        lastMeasuredWidth.current = shownWidth;
        reset();
      }
      observer?.observe(scroller);
    }
    return () => {
      window.removeEventListener("resize", reset);
      observer?.disconnect();
    };
  }, [windowed]);
  const hasRows = rows.length > 0;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const rowHeightRef = useRef(rowHeight);
  rowHeightRef.current = rowHeight;
  const activeIndex =
    props.activeId === null
      ? -1
      : rows.findIndex((row) => row.id === props.activeId);
  const activeIndexRef = useRef(activeIndex);
  activeIndexRef.current = activeIndex;
  // Whether keyboard focus is on a row of this list (set by the list's own
  // focus and blur handlers). The open row is kept drawn outside the window
  // only while it is.
  const rowFocused = useRef(false);
  const getScrollElement = useMemo(() => () => scrollRef.current, []);
  const estimateSize = useMemo(() => () => rowHeightRef.current, []);
  // Include `rows` in `getItemKey` so TanStack Virtual's `getMeasurements`
  // memo recomputes index->key offsets from `itemSizeCache` whenever Search/Fit
  // re-orders rows without changing `rows.length` (preventing a 1-line row
  // moved into a 2-line row's old index from inheriting a stale 20px gap).
  const getItemKey = useMemo(
    () => (index: number) => rows[index]?.id ?? index,
    [rows],
  );
  const heldRows = useRef(stale);
  const revealFirst = heldRows.current && !stale && activeIndex === 0;
  const rangeExtractor = useMemo(
    () => (range: Range) => {
      // The scroll event follows the paint that replaces the held rows.
      // Draw a full first viewport now, even if the last query was scrolled
      // so far down that its old window contains none of these rows.
      if (revealFirst && range.startIndex > 0)
        return defaultRangeExtractor({
          ...range,
          startIndex: 0,
          endIndex: range.endIndex - range.startIndex,
        });
      const indexes = defaultRangeExtractor(range);
      const currentActive = activeIndexRef.current;
      if (currentActive < 0 || indexes.includes(currentActive)) return indexes;
      // The open row stays drawn outside the window only while it holds
      // keyboard focus (J/K, X and Tab carry on from it). Otherwise a row
      // drawn far from the window left a blank stretch of unrendered list
      // between it and the drawn rows (936px on a 5,400-job list), and kept
      // an invisible row laid out on every scroll frame.
      if (!rowFocused.current) return indexes;
      return [...indexes, currentActive].sort((a, b) => a - b);
    },
    [revealFirst],
  );
  const measureVariableElement = useMemo(
    () =>
      variableRowHeight
        ? (element: Element, entry: ResizeObserverEntry | undefined) => {
            if (isInHiddenKeptRoute(element)) return rowHeightRef.current;
            const block = entry?.borderBoxSize?.[0]?.blockSize;
            const h =
              block && block > 0
                ? block
                : element.getBoundingClientRect().height;
            return h > 0 ? h : rowHeightRef.current;
          }
        : undefined,
    [variableRowHeight],
  );
  const virtualizer = useVirtualizer({
    enabled: windowed,
    count: windowed ? rows.length : 0,
    getScrollElement,
    estimateSize,
    getItemKey,
    ...(measureVariableElement
      ? {
          measureElement: measureVariableElement,
          useAnimationFrameWithResizeObserver: false,
        }
      : {}),
    overscan: OVERSCAN,
    // Avoid synchronous ReactDOM.flushSync inside native scroll events:
    // overscan (6 rows) and rangeExtractor already keep the active row mounted
    // before the scroll lands, so off-screen overscan churn never blocks the
    // keydown/scroll paint frame.
    useFlushSync: false,
    // The open row is always drawn, so it keeps focus and its key handling
    // when the person scrolls away from it.
    rangeExtractor,
  });
  const lastVirtualRowHeight = useRef(rowHeight);
  const lastRemeasureTick = useRef(remeasureTick);
  useLayoutEffect(() => {
    if (!windowed) return;
    if (variableRowHeight) {
      const widthChanged = lastRemeasureTick.current !== remeasureTick;
      lastRemeasureTick.current = remeasureTick;
      const remeasureMounted = (clearStaleCache: boolean) => {
        if (visibility.isHidden()) return;
        const list = listRef.current;
        if (!list || isInHiddenKeptRoute(list)) return;
        if (clearStaleCache) {
          virtualizer.measure();
          virtualizer.getVirtualItems();
        }
        for (const child of list.children) {
          if (!(child instanceof HTMLElement)) continue;
          const idx = Number(child.getAttribute("data-index"));
          const h = Math.round(child.getBoundingClientRect().height);
          if (Number.isInteger(idx) && idx >= 0 && h > 0) virtualizer.resizeItem(idx, h);
        }
      };
      remeasureMounted(widthChanged);
      return visibility.subscribe(() => remeasureMounted(false));
    }
    if (lastVirtualRowHeight.current === rowHeight) return;
    lastVirtualRowHeight.current = rowHeight;
    virtualizer.measure();
    return undefined;
  }, [rowHeight, remeasureTick, variableRowHeight, virtualizer, windowed, visibility, rows]);
  // A scroll box with no height has no layout to window by (a test's DOM):
  // every row is drawn, as an unwindowed list does.
  const drawWindow = windowed && virtualizer.scrollRect?.height !== 0;
  const windowItems = virtualizer.getVirtualItems();
  const hasDrawnRows = drawWindow ? windowItems.length > 0 : hasRows;
  useLayoutEffect(() => {
    const list = listRef.current;
    if (
      !windowed ||
      variableRowHeight ||
      !hasDrawnRows ||
      measured.current > 0 ||
      isInHiddenKeptRoute(list)
    )
      return;
    let tallest = 0;
    for (const row of list?.children ?? [])
      if (
        row instanceof HTMLElement &&
        !row.hasAttribute("data-exiting") &&
        !row.hasAttribute("data-list-row-skeleton")
      )
        tallest = Math.max(tallest, row.offsetHeight);
    if (tallest <= measured.current) return;
    measured.current = tallest;
    if (tallest !== rowHeight) setRowHeight(tallest);
  }, [windowed, hasDrawnRows, remeasureTick, rowHeight]);
  const rangeStart = virtualizer.range?.startIndex ?? 0;
  const visibleStart = revealFirst ? 0 : rangeStart;
  const visibleEnd =
    (virtualizer.range?.endIndex ?? -1) + 1 - (revealFirst ? rangeStart : 0);
  useEffect(() => {
    props.onVisibleRows?.(
      drawWindow ? rows.slice(visibleStart, visibleEnd) : rows,
    );
  }, [props.onVisibleRows, drawWindow, rows, visibleStart, visibleEnd]);

  const visibleRangeRef = useRef({ start: visibleStart, end: visibleEnd });
  visibleRangeRef.current = { start: visibleStart, end: visibleEnd };
  // Where each drawn row sat, so a row that leaves fades out in its place.
  const drawnTops = useRef<ReadonlyMap<number, number>>(new Map());
  // Keep visible rows, ±1 neighbor, the active row, and already-mounted
  // overscan rows synchronous; when `rows` changes (e.g. `s`/`h` triage),
  // defer mounting newly entering far-offscreen overscan rows (>1 row outside
  // the viewport) until after paint so triage never pays a synchronous row
  // mount + layout for an invisible row. Pure scrolling already runs off
  // Frame 0 via `useFlushSync: false`, so it mounts in one pass.
  const mountedRowIdsRef = useRef<Set<number>>(new Set());
  const mountedListKeyRef = useRef(listKey);
  const mountedRowsRef = useRef<readonly Row[]>(rows);
  const [overscanTick, setOverscanTick] = useState(0);
  const consumedOverscanTickRef = useRef(0);
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return undefined;
    const onUserScroll = () => {
      const now = performance.now();
      lastUserWheelAtRef.current = now;
      if (!windowed) return;
      wheelingUntilRef.current = now + WHEEL_FREEZE_MS;
      if (wheelFlushTimerRef.current !== null) {
        window.clearTimeout(wheelFlushTimerRef.current);
      }
      wheelFlushTimerRef.current = window.setTimeout(() => {
        wheelFlushTimerRef.current = null;
        wheelingUntilRef.current = -Infinity;
        if (hasDeferredRowsRef.current) {
          hasDeferredRowsRef.current = false;
          setWheelFlushTick((n) => n + 1);
        }
      }, WHEEL_FREEZE_MS);
    };
    scroller.addEventListener("wheel", onUserScroll, { passive: true });
    scroller.addEventListener("touchmove", onUserScroll, { passive: true });
    return () => {
      scroller.removeEventListener("wheel", onUserScroll);
      scroller.removeEventListener("touchmove", onUserScroll);
      wheelingUntilRef.current = -Infinity;
      if (wheelFlushTimerRef.current !== null) {
        window.clearTimeout(wheelFlushTimerRef.current);
        wheelFlushTimerRef.current = null;
      }
    };
  }, [windowed]);
  const { drawnWindowItems, hasDeferredOverscan } = useMemo(() => {
    if (!drawWindow) {
      return { drawnWindowItems: windowItems, hasDeferredOverscan: false };
    }
    const mountedIds = mountedRowIdsRef.current;
    const sameList = mountedListKeyRef.current === listKey;
    const rowsChanged = mountedRowsRef.current !== rows;
    const isRefillRender = overscanTick !== consumedOverscanTickRef.current;
    const wheeling =
      performance.now() - lastUserWheelAtRef.current < WHEEL_SUPPRESS_MS;
    const canDeferOuter =
      typeof ResizeObserver !== "undefined" &&
      sameList &&
      rowsChanged &&
      !revealFirst &&
      !wheeling &&
      mountedIds.size > 0 &&
      !isRefillRender &&
      visibleEnd > visibleStart;
    if (!canDeferOuter) {
      return { drawnWindowItems: windowItems, hasDeferredOverscan: false };
    }
    const kept: typeof windowItems = [];
    let deferred = false;
    for (const item of windowItems) {
      const row = rows[item.index];
      if (!row) continue;
      const nearViewport =
        item.index >= visibleStart - 1 && item.index <= visibleEnd + 1;
      if (nearViewport || item.index === activeIndex || mountedIds.has(row.id)) {
        kept.push(item);
      } else {
        deferred = true;
      }
    }
    return { drawnWindowItems: kept, hasDeferredOverscan: deferred };
  }, [drawWindow, windowItems, listKey, visibleStart, visibleEnd, rows, activeIndex, overscanTick, revealFirst]);

  const exiting = useExitingRows(rows, props.loading, drawWindow, listKey);
  const motion = useRowMotion(
    rows,
    props.loading,
    drawWindow,
    drawnTops,
    visibleRangeRef,
    lastUserWheelAtRef,
    scrollRef,
    rowHeight,
    variableRowHeight,
    listKey,
  );
  const windowItemsRef = useRef(drawnWindowItems);
  windowItemsRef.current = drawnWindowItems;
  useLayoutEffect(() => {
    consumedOverscanTickRef.current = overscanTick;
    mountedListKeyRef.current = listKey;
    mountedRowsRef.current = rows;
    const nextMounted = new Set<number>();
    const nextTops = new Map<number, number>();
    if (drawWindow) {
      for (const item of windowItemsRef.current) {
        const row = rows[item.index];
        if (!row) continue;
        nextMounted.add(row.id);
        nextTops.set(row.id, item.start);
      }
    }
    mountedRowIdsRef.current = nextMounted;
    drawnTops.current = nextTops;
  }, [drawWindow, rows, visibleStart, visibleEnd, rowHeight, listKey, drawnWindowItems, overscanTick]);

  // The open row kept drawn for keyboard focus outside the window is marked,
  // so it never reads as a drawn neighbour of the window's rows. When the
  // open row is not drawn at all, the first drawn row takes the list's one
  // Tab stop, so Tab still reaches the list.
  const tabStopFallback = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const windowStart = Math.max(0, visibleStart - OVERSCAN);
    const windowEnd = visibleEnd + OVERSCAN;
    for (const child of list.children) {
      if (!(child instanceof HTMLElement)) continue;
      const index = Number(child.getAttribute("data-index"));
      const offWindow =
        drawWindow &&
        Number.isInteger(index) &&
        child.hasAttribute("data-index") &&
        (index < windowStart || index >= windowEnd);
      if (offWindow) child.setAttribute("data-pinned-offscreen", "");
      else if (child.hasAttribute("data-pinned-offscreen"))
        child.removeAttribute("data-pinned-offscreen");
    }
    const fallback = tabStopFallback.current;
    const stops = [
      ...list.querySelectorAll<HTMLElement>(
        "[data-list-row-id]:not([data-exiting]) [aria-controls][tabindex='0']",
      ),
    ];
    if (stops.some((stop) => stop !== fallback)) {
      // The open row is drawn again and owns the Tab stop.
      if (fallback?.isConnected && fallback !== document.activeElement)
        fallback.setAttribute("tabindex", "-1");
      tabStopFallback.current = null;
      return;
    }
    if (stops.length > 0) return;
    const first = list.querySelector<HTMLElement>(
      "[data-list-row-id]:not([data-exiting]):not([data-pinned-offscreen]) [aria-controls]",
    );
    if (!first) return;
    first.setAttribute("tabindex", "0");
    tabStopFallback.current = first;
  }, [drawWindow, drawnWindowItems, visibleStart, visibleEnd, props.activeId]);

  useEffect(() => {
    if (!hasDeferredOverscan || visibility.isHidden()) return undefined;
    let timer: number | undefined;
    const refill = () => {
      if (visibility.isHidden()) return;
      startTransition(() => setOverscanTick((n) => n + 1));
    };
    const frame = window.requestAnimationFrame(() => {
      timer = window.setTimeout(refill, 0);
    });
    return () => {
      window.cancelAnimationFrame(frame);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [hasDeferredOverscan, visibility, rows, visibleStart, visibleEnd]);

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

  // Track programmatic scroll writes until the native scroll event lands so
  // rapid consecutive J/K jumps compute visibility from the latest scrollTop
  // without forcing a synchronous layout read on every key.
  const pendingScrollTopRef = useRef<number | null>(null);
  // A replacement page can open the same first job. The ordinary effect
  // only runs when the open ID changes, leaving a deeply scrolled list
  // beside details for an invisible job. Reset only on that replacement,
  // never while the previous rows are still drawn or on a live refresh.
  useLayoutEffect(() => {
    // Other layout updates can render before the native scroll event. Keep
    // drawing the top window until the virtualizer catches up.
    heldRows.current = stale || (revealFirst && rangeStart > 0);
    const scroller = scrollRef.current;
    if (!revealFirst || !scroller?.scrollTop) return;
    pendingScrollTopRef.current = 0;
    scroller.scrollTop = 0;
  }, [rangeStart, revealFirst, stale]);
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || !windowed) return undefined;
    const clearPending = () => {
      pendingScrollTopRef.current = null;
    };
    scroller.addEventListener("scroll", clearPending, { passive: true });
    return () => scroller.removeEventListener("scroll", clearPending);
  }, [windowed]);

  const drawWindowRef = useRef(drawWindow);
  drawWindowRef.current = drawWindow;

  const revealWindowIndex = useCallback(
    (index: number) => {
      if (index < 0) return;
      const scroller = scrollRef.current;
      if (index === 0 && scroller) {
        pendingScrollTopRef.current = 0;
        if (scroller.scrollTop !== 0) scroller.scrollTop = 0;
        return;
      }
      const viewHeight = virtualizer.scrollRect?.height ?? 0;
      if (variableRowHeight || !scroller || viewHeight <= 0) {
        virtualizer.scrollToIndex(index, { align: "auto" });
        return;
      }
      const size = rowHeightRef.current;
      const itemStart = index * size;
      const itemEnd = itemStart + size;
      const viewTop =
        pendingScrollTopRef.current ??
        virtualizer.scrollOffset ??
        scroller.scrollTop;
      if (itemStart >= viewTop && itemEnd <= viewTop + viewHeight) return;
      const maxScroll = Math.max(0, virtualizer.getTotalSize() - viewHeight);
      const target =
        itemEnd > viewTop + viewHeight ? itemEnd - viewHeight : itemStart;
      const clamped = Math.max(0, Math.min(maxScroll, target));
      if (Math.abs(clamped - viewTop) >= 0.5) {
        pendingScrollTopRef.current = clamped;
        scroller.scrollTop = clamped;
      }
    },
    [variableRowHeight, virtualizer],
  );

  useImperativeHandle(
    props.revealActiveRef,
    () => () => {
      const idx = activeIndexRef.current;
      if (idx < 0) return;
      if (drawWindowRef.current) {
        revealWindowIndex(idx);
        return;
      }
      const scroller = scrollRef.current;
      const activeRowId = rowsRef.current[idx]?.id;
      const row =
        activeRowId !== undefined
          ? listRef.current?.querySelector<HTMLElement>(
              `[data-list-row-id="${activeRowId}"]`,
            )
          : null;
      if (!scroller || !row) return;
      const box = scroller.getBoundingClientRect();
      const at = row.getBoundingClientRect();
      if (at.top < box.top) scroller.scrollTop -= box.top - at.top;
      else if (at.bottom > box.bottom)
        scroller.scrollTop += Math.min(at.bottom - box.bottom, at.top - box.top);
    },
    [revealWindowIndex],
  );

  useEffect(() => {
    const list = listRef.current;
    if (!list) return undefined;
    const handleTransition: ListRowTransitionHandler = (targetId, options) => {
      if (visibility.isHidden() || isInHiddenKeptRoute(list)) return;
      if (!options?.skipScroll && drawWindowRef.current) {
        revealWindowIndex(rowsRef.current.findIndex((row) => row.id === targetId));
      }
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement) || !list.contains(focused)) return;
      const next = list.querySelector<HTMLElement>(
        `[data-list-row-id="${targetId}"]:not([data-exiting]) [aria-controls]`,
      );
      if (next && next !== focused) moveRowFocus(next, focused);
    };
    listRowTransitions.set(list, handleTransition);
    return () => {
      if (listRowTransitions.get(list) === handleTransition) {
        listRowTransitions.delete(list);
      }
    };
  }, [revealWindowIndex, visibility]);

  // The open row stays in view in its list: when it opens (a click, J/K,
  // the next row after a move or an Undo), when it first arrives in a list
  // that opened with it already chosen, and when the list starts windowing.
  // Only the list scrolls, never the page around it, and a row already in
  // view does not move. A row the person scrolled away from is left alone
  // until it changes again.
  const activePresent = activeIndex >= 0;
  useEffect(() => {
    if (props.activeId === null || !activePresent || visibility.isHidden())
      return;
    // Never yank a person back to row 0 while they are actively wheel-scrolling
    // if background work (search/fit/daily run) swapped the open row.
    const focusInsideList =
      typeof document !== "undefined" &&
      document.activeElement instanceof Node &&
      Boolean(listRef.current?.contains(document.activeElement));
    if (
      !focusInsideList &&
      performance.now() - lastUserWheelAtRef.current < WHEEL_SUPPRESS_MS
    ) {
      return;
    }
    if (drawWindow) {
      revealWindowIndex(activeIndexRef.current);
      return;
    }
    const scroller = scrollRef.current;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-list-row-id="${props.activeId}"]`,
    );
    if (!scroller || !row) return;
    const box = scroller.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    if (at.top < box.top) scroller.scrollTop -= box.top - at.top;
    else if (at.bottom > box.bottom)
      scroller.scrollTop += Math.min(at.bottom - box.bottom, at.top - box.top);
  }, [props.activeId, activePresent, revealWindowIndex, drawWindow, visibility]);

  // A sidebar click takes focus before the kept route becomes inert. Remember
  // whether it came from a row, leaving editors, dialogs and toolbars alone.
  const returnToRow = useRef(false);
  useEffectWhileKeptRouteShown(() => {
    const focused = document.activeElement;
    if (
      returnToRow.current &&
      (focused === document.body ||
        focused?.closest("[data-job-finder-sidebar]"))
    ) {
      listRef.current
        ?.querySelector<HTMLElement>(
          "[data-list-row-id]:not([data-exiting]) [aria-controls][tabindex='0']",
        )
        ?.focus({ preventScroll: true });
    }
    const trackFocus = (event: FocusEvent) => {
      const target = event.target;
      if (
        !(target instanceof Element) ||
        target.closest("[data-job-finder-sidebar]")
      )
        return;
      returnToRow.current = Boolean(
        listRef.current?.contains(target) &&
        target.closest("[data-list-row-id]"),
      );
    };
    document.addEventListener("focusin", trackFocus);
    return () => document.removeEventListener("focusin", trackFocus);
  }, []);

  // Keyboard focus follows the open row while it is in the list: J/K (or
  // the next row opening after the open one left) move focus with it, so X
  // ticks the row the person sees open and Tab goes on from there, not from
  // the row first clicked. Focus elsewhere (the details, a field, the
  // toolbar) is left alone. Running in a passive effect avoids forcing a
  // synchronous full-document style/layout flush inside the keydown handler
  // when a cached detail pane commits in the same frame.
  useEffect(() => {
    const list = listRef.current;
    if (
      !list ||
      props.activeId === null ||
      visibility.isHidden() ||
      isInHiddenKeptRoute(list)
    )
      return;
    const focused = document.activeElement;
    const inList = focused instanceof HTMLElement && list.contains(focused);
    if (
      inList &&
      focused.hasAttribute("aria-controls") &&
      focused.closest("[data-list-row-id]")?.getAttribute("data-list-row-id") ===
        String(props.activeId)
    ) {
      return;
    }
    // A focused row that left the list drops focus to the page.
    const dropped =
      (focused === null || focused === document.body) && rowFocused.current;
    if (!inList && !dropped) return;
    const row = list.querySelector<HTMLElement>(
      `[data-list-row-id="${props.activeId}"]:not([data-exiting]) [aria-controls]`,
    );
    if (row && row !== focused) row.focus({ preventScroll: true });
  }, [props.activeId, visibility]);

  // A bulk action (or Clear, or Done) takes away the button that had focus.
  // Focus then goes to the open row, where J/K and X carry on, instead of
  // falling to the page.
  const sectionRef = useRef<HTMLElement>(null);
  const barFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const was = barFocus.current;
    if (!was || (was.isConnected && !was.matches(":disabled"))) return;
    barFocus.current = null;
    const section = sectionRef.current;
    if (isInHiddenKeptRoute(section)) return;
    const focused = document.activeElement;
    if (focused && focused !== document.body && focused !== was) return;
    (
      section?.querySelector<HTMLElement>(
        "[data-list-row-id] [aria-controls][tabindex='0']",
      ) ?? section?.querySelector<HTMLElement>("[data-list-status] button")
    )?.focus({ preventScroll: true });
  });

  // Rows re-sorting around the open one (a live fit re-check moves scores,
  // a search adds jobs above it) keep the open row where the person sees
  // it: the list scrolls by however far the row moved. A row already out of
  // view, a new list and the person's own scrolling are left alone. The order
  // itself stays live, so the list never shows a stale sort.
  const anchor = useRef<{
    id: number;
    index: number;
    offset: number;
    listKey: string;
  } | null>(null);
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const id = props.activeId;
    if (!scroller || id === null) {
      anchor.current = null;
      return;
    }
    if (isInHiddenKeptRoute(scroller)) return;
    let offset: number;
    let height: number;
    // Windowed lists know every row's exact offset from its index and shared
    // rowHeight — no synchronous getBoundingClientRect() layout thrash needed.
    if (drawWindow) {
      if (activeIndex < 0) {
        anchor.current = null;
        return;
      }
      if (variableRowHeight) {
        const item = virtualizer
          .getVirtualItems()
          .find((entry) => entry.index === activeIndex);
        if (!item) {
          anchor.current = null;
          return;
        }
        offset = item.start;
        height = item.size;
      } else {
        offset = activeIndex * rowHeight;
        height = rowHeight;
      }
    } else {
      const row = listRef.current?.querySelector<HTMLElement>(
        `[data-list-row-id="${id}"]:not([data-exiting])`,
      );
      if (!row) {
        anchor.current = null;
        return;
      }
      offset =
        row.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop;
      height = row.offsetHeight;
    }
    const before = anchor.current;
    anchor.current = { id, index: activeIndex, offset, listKey };
    // Only adjust scrollTop when rows were actually inserted/removed/reordered
    // above the open row (`before.index !== activeIndex`). Ignoring same-index
    // offset updates prevents variable-row-height re-measurement of row 0 from
    // yanking scrollTop > 0 and slicing the top row in half on job switches.
    if (
      !before ||
      before.id !== id ||
      before.index === activeIndex ||
      before.listKey !== listKey ||
      before.offset === offset ||
      performance.now() - lastUserWheelAtRef.current < WHEEL_SUPPRESS_MS
    )
      return;
    const shownAt = before.offset - scroller.scrollTop;
    if (shownAt + height <= 0 || shownAt >= scroller.clientHeight) return;
    scroller.scrollTop += offset - before.offset;
  }, [rows, props.activeId, rowHeight, drawWindow, activeIndex, listKey, variableRowHeight, virtualizer]);

  // A windowed list never draws its leaving rows, so they hold nothing up.
  const leaving = drawWindow ? 0 : exiting.length;
  // The previous page can itself be a useful zero-result message.
  const awaitingRows =
    props.pending || (props.loading && !(props.stale && props.empty));
  const showSkeleton = rows.length === 0 && leaving === 0 && awaitingRows;
  const showEmpty = rows.length === 0 && leaving === 0 && !awaitingRows;
  const showEndNote = Boolean(
    props.endNote &&
      !props.footer &&
      !hasMore &&
      !showSkeleton &&
      !showEmpty &&
      !props.error &&
      rows.length > 0,
  );
  const hasTrailingContent = Boolean(
    (!hasMore && !showSkeleton && props.footer) || showEndNote || hasMore,
  );
  const showColumnHeaders = Boolean(props.columnHeaders && !showEmpty);
  const totalWindowSize = drawWindow && !showSkeleton ? virtualizer.getTotalSize() : 0;
  const fitContent = rows.length > 0 && !hasMore && !showSkeleton && !showEmpty;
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
  const select = props.onSelectionChange;
  const allMatchingLabel = props.totalCapped
    ? "Select all matching"
    : `Select all ${totalText} matching`;

  // No "0 jobs" over rows that are on their way.
  // A summary held over from the previous filter stays as it was.
  const summaryLoading = Boolean(
    (props.loading && !stale) || (props.pending && rows.length === 0),
  );
  const summary =
    summaryLoading ? (
      <span
        aria-label={`Loading ${noun}s`}
        className="inline-block h-3 w-20 align-middle"
        role="status"
      >
        <LoadingPlaceholder immediate={props.immediatePlaceholder ?? false}>
          <span className="skeleton block size-full" />
        </LoadingPlaceholder>
      </span>
    ) : props.error && rows.length === 0 ? null : ( // unknown, and the state below says so. // Nor "0 jobs" over a list that could not be read: the count is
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
            props.error && rows.length === 0 && !selecting && "hidden",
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
            <div
              // Keep the count and select-all together. On narrow lists the
              // actions start below them and wrap as whole buttons.
              className={cn(
                "flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5",
                // Compact, the bar's own 4px padding is the room around it.
                !props.compact && "py-1.5",
              )}
              data-selection-bar
            >
              <span className="flex w-6 shrink-0 justify-center">
                <Checkbox
                  aria-label={
                    props.selectedCount > 0
                      ? "Clear the selection"
                      : complete
                        ? `Select all ${totalText} ${nouns}`
                        : `Select all ${rows.length.toLocaleString()} shown ${noun}${rows.length === 1 ? "" : "s"}`
                  }
                  checked={
                    allChecked
                      ? true
                      : props.selectedCount > 0
                        ? "indeterminate"
                        : false
                  }
                  disabled={rows.length === 0}
                  onCheckedChange={() =>
                    select((current) =>
                      props.selectedCount > 0
                        ? clearSelected(current)
                        : stepSelectAll(current, rows, complete),
                    )
                  }
                  // The tooltip says what a click does now, like the name:
                  // with anything ticked the box clears, it never selects.
                  title={
                    props.selectedCount > 0
                      ? "Clear the selection"
                      : `Select all · ${modShortcut("A")}`
                  }
                />
              </span>
              {/* The count is never cut ("2 s"): it keeps its whole width,
                  and "Select all" takes the room left beside it. */}
              <span
                aria-live="polite"
                className="shrink-0 whitespace-nowrap text-(length:--text-small) font-medium tabular-nums text-foreground"
                data-selection-count
              >
                {props.countText ??
                  (props.counting
                    ? "Counting…"
                    : props.selectedCount === 0 && !props.selection.all
                      ? // Nothing ticked yet: what to do, not "0 selected".
                        `Tick ${noun}s`
                      : `${selectedText} selected`)}
              </span>
              <div
                className="flex min-w-0 flex-1 basis-0 items-center gap-2 overflow-hidden"
                data-select-all-room
              >
                {offerAll ? (
                  <Button
                    // The full words are its name; a narrow bar drops
                    // "matching" so the actions keep their room, but never
                    // the verb: a bare "All 60" beside "50 selected" read
                    // as a count, not as a button. When neither form fits,
                    // the button is not drawn at all (no blank button in
                    // the Tab order); ⌘A still selects all matching.
                    aria-label={allMatchingLabel}
                    className="min-w-0 shrink px-2 has-[[data-fit-none]]:invisible"
                    onClick={() => select(selectAll())}
                    size="toolbar"
                    title={`${allMatchingLabel} · ${modShortcut("A")} again`}
                    type="button"
                    variant="ghost"
                  >
                    {/* One wording on every list, "Select all N matching";
                        a cramped bar says "Select all N", whole, or leaves
                        it to the tri-state box (never "elect all"). */}
                    <FitText
                      boxClassName="min-w-0"
                      candidates={[
                        allMatchingLabel,
                        props.totalCapped
                          ? "Select all"
                          : `Select all ${totalText}`,
                      ]}
                      className="text-(--link)"
                      room={selectAllRoom}
                      title={null}
                      watch={watchSelectAllRoom}
                    />
                  </Button>
                ) : null}
              </div>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-2 gap-y-1.5 @max-md/listbar:min-h-8 @max-md/listbar:basis-full">
                {props.selectedCount > 0 ? props.bulkActions : null}
                <Button
                  disabled={props.selectedCount === 0}
                  onClick={() => select(SELECTING)}
                  size="toolbar"
                  type="button"
                  variant="ghost"
                >
                  Clear
                </Button>
                <Button
                  className="ml-auto"
                  onClick={() => select(NO_SELECTION)}
                  size="toolbar"
                  title="Leave select mode · Esc"
                  type="button"
                  variant="outline"
                >
                  Done
                </Button>
              </div>
            </div>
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
                  rows.length === 0 && "invisible",
                )}
                disabled={rows.length === 0}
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
            className="shrink-0 border-b border-(--surface-panel-border) bg-(--surface-muted)"
            data-list-column-headers
          >
            {props.columnHeaders}
          </div>
        ) : null}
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
                {showSkeleton ? (
                  <LoadingPlaceholder
                    immediate={props.immediatePlaceholder ?? false}
                  >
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
                )}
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
            syncKey={`${rows.length}:${totalWindowSize}:${showEmpty ? 1 : 0}:${showSkeleton ? 1 : 0}:${hasTrailingContent ? 1 : 0}:${showColumnHeaders ? 1 : 0}`}
          />
        </div>
      </section>
    </ListModeContext.Provider>
  );
}

/** The rows in order, with each leaving row back at the place it left. */
function withExiting<Row extends { id: number }>(
  rows: readonly Row[],
  exiting: readonly ExitingRow<Row>[],
): (Row | (ExitingRow<Row> & { exiting: true }))[] {
  if (exiting.length === 0) return [...rows];
  const out: (Row | (ExitingRow<Row> & { exiting: true }))[] = [...rows];
  for (const entry of [...exiting].sort((a, b) => a.index - b.index))
    out.splice(Math.min(entry.index, out.length), 0, {
      ...entry,
      exiting: true,
    });
  return out;
}
