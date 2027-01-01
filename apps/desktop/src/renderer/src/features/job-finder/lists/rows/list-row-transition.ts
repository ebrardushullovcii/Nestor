import { isInHiddenKeptRoute } from "../list-route-visibility";

export type ListRowTransitionHandler = (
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
export const listRowTransitions = new WeakMap<
  HTMLUListElement,
  ListRowTransitionHandler
>();

export function moveRowFocus(next: HTMLElement, focused: HTMLElement): void {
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
