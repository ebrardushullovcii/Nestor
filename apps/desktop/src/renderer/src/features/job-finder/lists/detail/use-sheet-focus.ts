import { useContext, useLayoutEffect, useRef } from "react";
import { KeptRouteVisibilityContext } from "../../shared/layout/kept-route-visibility";
import { isInHiddenKeptRoute } from "../list-route-visibility";

/** Whether a details panel lies over its list right now (sheet mode). */
function sheetCoversList(panel: HTMLElement): boolean {
  const { position } = getComputedStyle(panel);
  return position === "absolute" || position === "fixed";
}
function hasVisibleModal(): boolean {
  for (const modal of document.querySelectorAll('[aria-modal="true"]')) {
    if (!modal.closest('[data-kept-route="hidden"]')) return true;
  }
  return false;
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
export function useSheetFocus(props: {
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
          (target.closest(
            "[role='menu'], [role='listbox'], [role='menubar']",
          ) ||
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
