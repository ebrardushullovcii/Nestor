import type { useShortlistTab } from "./list/use-shortlist-tab";
import type { ShortlistActionState } from "./shortlist-screen-model";
import type { useDetailSheet } from "../lists";
import type { RefObject, Dispatch, SetStateAction } from "react";
import { FILTER_ID } from "./list/shortlist-list-search";
import { useCallback } from "react";
import {
  ASSISTANT_PANEL,
  isEditableShortcutTarget,
} from "@renderer/lib/shortcut-events";
import {
  NO_SELECTION,
  stepSelectAll,
  toggleSelection,
  useListKeys,
} from "../lists";
import { hasOpenJobFinderOverlays } from "../shared/navigation/job-finder-overlay-ownership";
import { useEffectWhileKeptRouteShown } from "../shared/layout/kept-route-visibility";

interface ShortlistKeysInput {
  list: ReturnType<typeof useShortlistTab>["list"];
  activeId: number | null;
  setActiveId: Dispatch<SetStateAction<number | null>>;
  setSelection: ReturnType<typeof useShortlistTab>["setSelection"];
  latest: RefObject<ShortlistActionState>;
  approveAndApply: () => Promise<void>;
  activeIdRef: RefObject<number | null>;
  sheet: ReturnType<typeof useDetailSheet>;
}

export function useShortlistKeys({
  list,
  activeId,
  setActiveId,
  setSelection,
  latest,
  approveAndApply,
  activeIdRef,
  sheet,
}: ShortlistKeysInput) {
  useListKeys({
    rows: list.rows,
    activeId,
    setActiveId,
    toggle: (id, shiftKey) =>
      setSelection((current) =>
        toggleSelection(current, id, shiftKey, list.rows),
      ),
    selectAll: () =>
      setSelection((current) =>
        stepSelectAll(
          current,
          latest.current.list.rows,
          latest.current.list.nextCursor === null &&
            !latest.current.list.totalCapped &&
            latest.current.list.rows.length >= latest.current.list.total,
        ),
      ),
    clearSelection: () => setSelection(NO_SELECTION),
    loadMore: () => void list.loadMore(),
    filterSelector: `#${FILTER_ID}`,
  });
  // Cmd/Ctrl+Enter approves, queues Apply, and opens the next one, even while
  // editing the resume: the edit is saved first. Nothing else a person types
  // here is (a cover letter, a note, a search), so there the keys do nothing.
  useEffectWhileKeptRouteShown(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
      if (latest.current.tab !== "shortlisted") return;
      const { target } = event;
      if (
        target instanceof HTMLElement &&
        (target.closest(ASSISTANT_PANEL) ||
          target.closest("[data-rewrite-note-form]") ||
          target.closest("[data-inline-diff-editor]") ||
          (isEditableShortcutTarget(target) &&
            target.dataset.resumeEditorTarget === undefined))
      )
        return;
      // A menu or dialog that is open has the keys to itself.
      if (hasOpenJobFinderOverlays()) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      // Only for a resume in view: a narrow window can show the list alone.
      if (
        !document
          .querySelector(`[data-resume-job-id="${latest.current.activeId}"]`)
          ?.checkVisibility()
      )
        return;
      event.preventDefault();
      void approveAndApply();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [approveAndApply]);

  const openRow = useCallback(
    (id: number) => {
      // Pressing the open row again only brings a stacked sheet back: the
      // resume stays mounted at the person's own scroll position.
      if (id !== activeIdRef.current) setActiveId(id);
      sheet.openIfStacked();
    },
    [setActiveId, sheet.openIfStacked],
  );
  const toggle = useCallback(
    (id: number, shiftKey: boolean) =>
      setSelection((current) =>
        toggleSelection(current, id, shiftKey, latest.current.list.rows),
      ),
    [setSelection],
  );

  return { openRow, toggle };
}
