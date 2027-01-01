import type {
  AssistantAttachment,
  AssistantContextReference,
  AssistantEntityRef,
} from "@nestor/contracts";
import { ASSISTANT_PANEL } from "@renderer/lib/shortcut-events";
import { useCallback, useEffect, useRef } from "react";
import type { useLocation } from "react-router-dom";
import {
  composeContextReference,
  type AssistantContextPatch,
} from "./assistant-context-capture";

type PageSelection = { text: string; at: number } | null;
export function useAssistantContextSources(
  location: ReturnType<typeof useLocation>,
) {
  const sources = useRef(
    new Map<
      string,
      { getter: () => AssistantContextPatch | null; priority: number }
    >(),
  );
  const locationRef = useRef(location);
  locationRef.current = location;
  const lastSelection = useRef<PageSelection>(null);
  // A selection belongs to the screen it was made on.
  useEffect(() => {
    lastSelection.current = null;
  }, [location.pathname]);

  return { sources, locationRef, lastSelection };
}
export function useAssistantContextCapture({
  sources,
  locationRef,
  lastSelection,
}: ReturnType<typeof useAssistantContextSources>) {
  // Text the person selected on the page (outside the sidebar) is sent with
  // the next message as the selection.
  useEffect(() => {
    const onSelection = () => {
      const active = document.activeElement;
      // Text fields keep their selection out of window.getSelection().
      if (
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLInputElement
      ) {
        if (active.closest(ASSISTANT_PANEL)) return;
        const start = active.selectionStart ?? 0;
        const end = active.selectionEnd ?? 0;
        lastSelection.current =
          end > start
            ? {
                text: active.value.slice(start, end).slice(0, 4_000),
                at: Date.now(),
              }
            : // A caret placed in a page field means the person deselected.
              null;
        return;
      }
      const selection = window.getSelection();
      const anchor = selection?.anchorNode ?? null;
      const inSidebar =
        anchor instanceof Node &&
        (anchor instanceof Element ? anchor : anchor.parentElement)?.closest(
          ASSISTANT_PANEL,
        );
      if (inSidebar) return;
      const text = selection?.toString().trim() ?? "";
      // Moving focus to the composer passes through empty selections; only
      // a new selection replaces the one the person made.
      if (text.length > 0) {
        lastSelection.current = { text: text.slice(0, 4_000), at: Date.now() };
      }
    };
    document.addEventListener("selectionchange", onSelection);
    document.addEventListener("select", onSelection, true);
    return () => {
      document.removeEventListener("selectionchange", onSelection);
      document.removeEventListener("select", onSelection, true);
    };
  }, []);

  const registerContext = useCallback(
    (id: string, getter: () => AssistantContextPatch | null, priority = 0) => {
      const entry = { getter, priority };
      sources.current.set(id, entry);
      return () => {
        if (sources.current.get(id) === entry) sources.current.delete(id);
      };
    },
    [],
  );

  const collectPatches = useCallback(() => {
    const patches: AssistantContextPatch[] = [];
    // Higher priority merges last and wins: a list that knows the ticked
    // rows beats the screen's own list.
    const ordered = [...sources.current.values()].sort(
      (left, right) => left.priority - right.priority,
    );
    for (const { getter } of ordered) {
      try {
        const patch = getter();
        if (patch) patches.push(patch);
      } catch {
        // A screen that cannot describe itself contributes nothing.
      }
    }
    return patches;
  }, []);

  const peekFocus = useCallback(
    () =>
      collectPatches().reduce<AssistantEntityRef | null>(
        (current, patch) => patch.focus ?? current,
        null,
      ),
    [collectPatches],
  );

  const captureContext = useCallback<CaptureContext>(
    async (extra) => {
      const patches = collectPatches();
      // The route and selection belong to this send, even if the browser
      // read finishes after the person navigates or selects more text.
      const { pathname, search } = locationRef.current;
      const now = Date.now();
      const held = lastSelection.current;
      lastSelection.current = null;
      let browser: AssistantContextReference["browser"] = null;
      try {
        const state = await window.nestor?.browser?.getState();
        const tab = state?.tabs.find((entry) => entry.id === state.activeTabId);
        if (
          state &&
          tab &&
          state.phase !== "closed" &&
          state.presentation !== "minimized"
        ) {
          browser = {
            tabId: tab.id,
            url: tab.url,
            title: tab.title,
            visible: true,
          };
        }
      } catch {
        browser = null;
      }
      // A selection older than ten minutes is not what "this" means now.
      const selectedText = held && now - held.at < 600_000 ? held.text : null;
      return composeContextReference({
        pathname,
        search,
        patches,
        browser,
        selectedText,
        mentions: extra.mentions,
        attachments: extra.attachments,
        now: new Date(now).toISOString(),
      });
    },
    [collectPatches],
  );

  return { registerContext, captureContext, peekFocus };
}
type CaptureContext = (extra: {
  mentions: AssistantEntityRef[];
  attachments: AssistantAttachment[];
}) => Promise<AssistantContextReference>;
