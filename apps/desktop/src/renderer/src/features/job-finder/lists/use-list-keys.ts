import { useContext, useEffect, useRef } from "react";

import { KeptRouteVisibilityContext } from "../shared/kept-route-visibility";

import { prepareListRowTransition } from "./list-row-transition";

function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

export interface ListKeys {
  rows: readonly { id: number }[];
  activeId: number | null;
  setActiveId: (id: number) => void;
  /** Ticks or unticks a row (X or Space; Shift for a range); starts select mode. */
  toggle: (id: number, shiftKey: boolean) => void;
  /**
   * Ctrl/Cmd+A: the rows shown, then every matching row on a second press
   * (`stepSelectAll`); starts select mode.
   */
  selectAll: () => void;
  /** Escape: unticks everything and leaves select mode. */
  clearSelection: () => void;
  /** U or Ctrl/Cmd+Z. */
  undo?: () => void;
  /** O or Enter on the active row. */
  open?: (id: number) => void;
  /** The screen's own keys, lowercase: `{ s: shortlist, h: hide }`. */
  actions?: Readonly<Record<string, () => void>>;
  /** Asked for when the active row nears the end of what is loaded. */
  loadMore?: () => void;
  /** Focused with "/". */
  filterSelector?: string;
}

/**
 * The same keys on every list: J/K or arrows to move, X or Space to tick,
 * Cmd/Ctrl+A for all, Escape to leave select mode, U to undo, O to open, "/"
 * to filter, and
 * the screen's own letters. Quiet while typing, while a dialog is open, and
 * while the screen is kept hidden behind another one.
 */
export function useListKeys(keys: ListKeys): void {
  const latest = useRef(keys);
  latest.current = keys;
  const visibility = useContext(KeptRouteVisibilityContext);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (visibility.isHidden() || event.defaultPrevented) return;
      if (!canHandleListKey(event)) return;
      if (handleListKey(event, latest.current)) event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [visibility]);
}

function canHandleListKey(event: KeyboardEvent) {
  const target = event.target;
  if (
    target instanceof HTMLElement &&
    target.closest("button, a, [role='button']") &&
    (event.key === "Enter" || event.key === " ")
  )
    return false;
  if (isTyping(target)) {
    if (event.key === "Escape" && target instanceof HTMLElement) target.blur();
    return false;
  }
  for (const modal of document.querySelectorAll('[aria-modal="true"]')) {
    if (!modal.closest('[data-kept-route="hidden"]')) return false;
  }
  return true;
}

function handleListKey(event: KeyboardEvent, current: ListKeys) {
  const key = event.key.toLowerCase();
  const mod = event.ctrlKey || event.metaKey;
  const index = current.rows.findIndex((row) => row.id === current.activeId);
  if (mod && key === "a") current.selectAll();
  else if (mod && key === "z" && current.undo) current.undo();
  else if (mod || event.altKey) return false;
  else
    return handleUnmodifiedListKey({
      key,
      index,
      shiftKey: event.shiftKey,
      current,
    });
  return true;
}

function handleUnmodifiedListKey(input: {
  key: string;
  index: number;
  shiftKey: boolean;
  current: ListKeys;
}) {
  const { key, index, shiftKey, current } = input;
  if (key === "arrowdown" || key === "j") stepList(current, index, 1);
  else if (key === "arrowup" || key === "k") stepList(current, index, -1);
  else if (key === "x" || key === " ") {
    if (current.activeId !== null) current.toggle(current.activeId, shiftKey);
  } else if (key === "escape") current.clearSelection();
  else if (key === "u" && current.undo) current.undo();
  else if ((key === "o" || key === "enter") && current.open) {
    if (current.activeId !== null) current.open(current.activeId);
  } else if (key === "/" && current.filterSelector) {
    return focusListFilter(current.filterSelector);
  } else {
    const action = current.actions?.[key];
    if (!action) return false;
    action();
  }
  return true;
}
function stepList(current: ListKeys, index: number, delta: number) {
  const next = Math.max(0, Math.min(current.rows.length - 1, index + delta));
  const row = current.rows[next];
  if (row && row.id !== current.activeId) {
    prepareListRowTransition(row.id);
    current.setActiveId(row.id);
  }
  if (delta > 0 && next >= current.rows.length - 5) current.loadMore?.();
}
function focusListFilter(selector: string) {
  const field = [...document.querySelectorAll<HTMLElement>(selector)].find(
    (node) =>
      !node.closest('[data-kept-route="hidden"], [inert]') &&
      !(node instanceof HTMLInputElement && node.disabled),
  );
  if (!field) return false;
  field.focus();
  return true;
}
