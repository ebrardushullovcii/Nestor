import { useWorkspaceShortcuts } from "@renderer/components/workspace/use-workspace-shortcuts";
import { useEffect } from "react";
import {
  eventMatchesJobFinderShortcut,
  isEditableShortcutTarget,
  isImeComposingEvent,
  isInteractiveShortcutTarget,
} from "../shared/navigation/job-finder-shortcuts";
import { useHasOpenJobFinderOverlays } from "../shared/navigation/job-finder-overlay-ownership";

interface UseJobFinderShellShortcutsInput {
  isOverlayOpen: boolean;
  isSearchOpen: boolean;
  onOpenGlobalSearch: () => void;
  onOpenShortcuts: () => void;
  /** Cmd/Ctrl+I shows or hides the assistant sidebar, anywhere. */
  onToggleAssistant?: () => void;
  onToggleSidebar: () => void;
}

/**
 * Shell-level keyboard shortcuts. Cmd/Ctrl+K opens or focuses the global
 * search; Cmd/Ctrl+B toggles the sidebar and only fires at the wide layout
 * breakpoint while no modal or popover owns the surface. The "/" alias only
 * fires outside editable, interactive, and modal contexts. Overlay surfaces
 * register with the shared LIFO ownership stack, so Task Center, menus,
 * dialogs, and screen modals block both aliases without prop threading, while
 * Cmd/Ctrl+K stays available as the summon. "?" opens the keyboard-shortcut
 * reference under the same non-editable, non-overlay conditions as "/". Every
 * handler respects defaultPrevented and IME composition.
 */
export function useJobFinderShellShortcuts(
  input: UseJobFinderShellShortcutsInput,
): void {
  const {
    isOverlayOpen,
    isSearchOpen,
    onOpenGlobalSearch,
    onOpenShortcuts,
    onToggleAssistant,
    onToggleSidebar,
  } = input;
  const hasRegisteredOverlays = useHasOpenJobFinderOverlays();
  const isAnyOverlayOpen = isOverlayOpen || hasRegisteredOverlays;

  useWorkspaceShortcuts({
    blocked: isAnyOverlayOpen || isSearchOpen,
    onOpenShortcuts,
    onToggleSidebar,
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) {
        return;
      }

      if (eventMatchesJobFinderShortcut(event, "mod+k")) {
        event.preventDefault();
        onOpenGlobalSearch();
        return;
      }

      if (onToggleAssistant && eventMatchesJobFinderShortcut(event, "mod+i")) {
        event.preventDefault();
        onToggleAssistant();
        return;
      }

      if (
        eventMatchesJobFinderShortcut(event, "/") &&
        !isAnyOverlayOpen &&
        !isEditableShortcutTarget(event.target)
      ) {
        // On a list, "/" goes to that list's own search, also from a focused
        // row; elsewhere it opens the workspace search.
        if (focusVisibleListSearch()) {
          event.preventDefault();
          return;
        }
        if (!isInteractiveShortcutTarget(event.target)) {
          event.preventDefault();
          onOpenGlobalSearch();
          return;
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isAnyOverlayOpen, onOpenGlobalSearch, onToggleAssistant]);
}

/** Marks the text search of a list screen so "/" can find it. */
const LIST_SEARCH_ATTRIBUTE = "data-list-search";

/**
 * Focuses the search field of the list on screen, if there is one, and
 * selects its text so typing replaces the old query. Screens kept mounted
 * behind another one (`data-kept-route="hidden"`) do not count.
 */
function focusVisibleListSearch(root: ParentNode = document): boolean {
  const fields = root.querySelectorAll<HTMLInputElement>(
    `input[${LIST_SEARCH_ATTRIBUTE}]`,
  );
  for (const field of fields) {
    if (
      field.disabled ||
      field.closest('[data-kept-route="hidden"], [inert]')
    ) {
      continue;
    }
    if (field.getClientRects().length === 0) continue;
    field.focus();
    field.select();
    return true;
  }
  return false;
}
