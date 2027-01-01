import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import {
  JOB_FINDER_GLOBAL_SEARCH_LABEL,
  type JobFinderGlobalSearchEntry,
} from "./search-entries";
import { useJobFinderOverlayOwnership } from "../shared/navigation/job-finder-overlay-ownership";
import {
  eventMatchesJobFinderShortcut,
  isImeComposingEvent,
} from "../shared/navigation/job-finder-shortcuts";
import { JobFinderGlobalSearch } from "./search-field";
import type { JobFinderGlobalSearchMore } from "./use-saved-job-search";
import "./global-search.css";

function getDialogFocusableElements(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled])",
    ),
  ).filter(
    (element) =>
      element.tabIndex >= 0 && element.getAttribute("aria-hidden") !== "true",
  );
}

export function JobFinderGlobalSearchDialog(props: {
  entries: readonly JobFinderGlobalSearchEntry[];
  focusRequest: number;
  onClose: () => void;
  onNavigate: (entry: JobFinderGlobalSearchEntry) => void;
  searchMore?: JobFinderGlobalSearchMore;
}) {
  const panelRef = useRef<HTMLElement | null>(null);
  const restoreFocusRef = useRef<Element | null>(null);
  const { isTopmost: isDialogTopmost } = useJobFinderOverlayOwnership({
    active: true,
    modal: true,
    close: () => props.onClose(),
  });

  const focusSearchInput = useCallback(() => {
    const input = panelRef.current?.querySelector<HTMLInputElement>("input");
    input?.focus({ preventScroll: true });
    input?.select();
  }, []);

  useLayoutEffect(() => {
    restoreFocusRef.current = document.activeElement;
    const appRoot = document.getElementById("root");
    const previousInert = appRoot?.getAttribute("inert") ?? null;
    const previousAriaHidden = appRoot?.getAttribute("aria-hidden") ?? null;
    focusSearchInput();
    appRoot?.setAttribute("inert", "");
    appRoot?.setAttribute("aria-hidden", "true");
    return () => {
      if (appRoot) {
        if (previousInert === null) appRoot.removeAttribute("inert");
        else appRoot.setAttribute("inert", previousInert);
        if (previousAriaHidden === null) appRoot.removeAttribute("aria-hidden");
        else appRoot.setAttribute("aria-hidden", previousAriaHidden);
      }
    };
  }, [focusSearchInput]);

  // React restores the selection of a still-mounted control after layout
  // cleanup. Return to our caller after that, even if another overlay briefly
  // took focus while the palette was open.
  useEffect(() => {
    const caller = restoreFocusRef.current;
    return () => {
      if (caller instanceof HTMLElement && caller.isConnected) {
        caller.focus({ preventScroll: true });
      }
    };
  }, []);

  const focusedRequest = useRef(props.focusRequest);
  useLayoutEffect(() => {
    if (props.focusRequest === focusedRequest.current) {
      return;
    }
    focusedRequest.current = props.focusRequest;
    focusSearchInput();
  }, [focusSearchInput, props.focusRequest]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isImeComposingEvent(event)) {
        return;
      }
      if (event.key === "Escape") {
        // A surface opened above this dialog owns the first Escape.
        if (!isDialogTopmost()) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        props.onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isDialogTopmost, props.onClose]);

  function handlePanelKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (!isDialogTopmost()) return;
    // Leave the two workspace-wide shortcuts to the shell. Ordinary input
    // and handled keys must never bubble through the portal to the page.
    if (
      eventMatchesJobFinderShortcut(event, "mod+k") ||
      eventMatchesJobFinderShortcut(event, "mod+i")
    )
      return;
    event.stopPropagation();
    if (event.defaultPrevented || isImeComposingEvent(event.nativeEvent))
      return;
    if (event.key === "Escape") {
      event.preventDefault();
      props.onClose();
      return;
    }
    if (event.key !== "Tab") {
      return;
    }
    const focusableElements = Array.from(
      panelRef.current ? getDialogFocusableElements(panelRef.current) : [],
    );
    if (focusableElements.length === 0) {
      return;
    }
    event.preventDefault();
    const currentIndex = focusableElements.findIndex(
      (element) => element === document.activeElement,
    );
    const nextIndex = event.shiftKey
      ? (currentIndex - 1 + focusableElements.length) % focusableElements.length
      : (currentIndex + 1) % focusableElements.length;
    focusableElements[nextIndex]?.focus();
  }

  function handleNavigate(entry: JobFinderGlobalSearchEntry) {
    props.onNavigate(entry);
    props.onClose();
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[70] [contain:layout_paint]"
      role="presentation"
    >
      <div
        aria-hidden="true"
        className="workspace-search-scrim absolute inset-0 bg-(--modal-scrim)"
        onClick={props.onClose}
      />
      <section
        aria-label={JOB_FINDER_GLOBAL_SEARCH_LABEL}
        aria-modal="true"
        className="workspace-search-panel absolute inset-x-4 top-16 mx-auto max-h-[calc(100dvh-5rem)] max-w-xl overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) bg-card p-3 shadow-(--modal-shadow)"
        onKeyDown={handlePanelKeyDown}
        ref={panelRef}
        role="dialog"
      >
        <button
          aria-label="Close search"
          className="absolute right-3 top-2.5 z-10 inline-flex h-6 items-center gap-1 rounded-(--radius-small) px-1.5 text-xs text-foreground-muted hover:bg-accent hover:text-foreground focus-visible:outline-none focus-ring"
          onClick={props.onClose}
          title="Close (Esc)"
          type="button"
        >
          <kbd>Esc</kbd>
          <X aria-hidden="true" className="size-3.5" />
        </button>
        <JobFinderGlobalSearch
          entries={props.entries}
          onNavigate={handleNavigate}
          {...(props.searchMore ? { searchMore: props.searchMore } : {})}
          resultsLayout="in-flow"
        />
      </section>
    </div>,
    document.body,
  );
}
