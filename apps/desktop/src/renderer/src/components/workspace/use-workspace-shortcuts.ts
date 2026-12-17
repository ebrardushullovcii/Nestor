import { useEffect } from "react";
import {
  matchesShortcut,
  isEditableShortcutTarget,
  isInteractiveShortcutTarget,
  isImeComposingEvent,
} from "@renderer/lib/shortcut-events";
import { SIDEBAR_RAIL_MAX_WIDTH_PX } from "./use-workspace-sidebar";

export function useWorkspaceShortcuts({
  blocked,
  onOpenShortcuts,
  onToggleSidebar,
  canToggleSidebar,
}: {
  blocked: boolean;
  onOpenShortcuts: () => void;
  onToggleSidebar: () => void;
  canToggleSidebar?: boolean;
}) {
  useEffect(() => {
    if (blocked) return;
    const handle = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        isImeComposingEvent(event) ||
        isEditableShortcutTarget(event.target)
      )
        return;
      const help =
        matchesShortcut(event, "?") &&
        !isInteractiveShortcutTarget(event.target);
      const toggle =
        matchesShortcut(event, "mod+b") &&
        (canToggleSidebar ??
          window.matchMedia?.(`(min-width: ${SIDEBAR_RAIL_MAX_WIDTH_PX + 1}px)`)
            .matches);
      if (!help && !toggle) return;
      if (
        document.querySelector(
          '[aria-modal="true"],[role="menu"],[role="listbox"][data-state="open"]',
        )
      )
        return;
      event.preventDefault();
      if (help) onOpenShortcuts();
      else onToggleSidebar();
    };
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, [blocked, canToggleSidebar, onOpenShortcuts, onToggleSidebar]);
}
