export interface ShortcutKeyEvent {
  altKey: boolean;
  ctrlKey: boolean;
  isComposing?: boolean;
  key: string;
  metaKey: boolean;
  shiftKey: boolean;
}

export function matchesShortcut(
  event: ShortcutKeyEvent,
  combo: "/" | "?" | `mod+${string}`,
): boolean {
  if (combo === "/" || combo === "?") {
    return (
      event.key === combo && !event.altKey && !event.ctrlKey && !event.metaKey
    );
  }

  const shortcutKey = combo.slice(4);
  return (
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === shortcutKey
  );
}

export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  const tagName = target.tagName;
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  const contenteditable = target.getAttribute("contenteditable");
  return contenteditable !== null && contenteditable !== "false";
}

/**
 * The Assistant's panel, for keys pressed inside it. `<html>` carries
 * data-assistant-sidebar too (docked, narrow or closed, for styling), so the
 * bare attribute matches every element on the page and would treat the whole
 * page as the panel.
 */
export const ASSISTANT_PANEL = "aside[data-assistant-sidebar]";

const INTERACTIVE_SHORTCUT_TARGET_SELECTOR =
  "button, a, select, summary, [role='button'], [role='combobox'], [role='menuitem'], [role='option'], [role='tab']";

export function isInteractiveShortcutTarget(
  target: EventTarget | null,
): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return target.closest(INTERACTIVE_SHORTCUT_TARGET_SELECTOR) !== null;
}

export function isImeComposingEvent(event: {
  isComposing?: boolean;
  keyCode?: number;
}): boolean {
  return Boolean(event.isComposing) || event.keyCode === 229;
}
