import { useLayoutEffect } from "react";
import { type JobFinderGlobalSearchEntry } from "./search-entries";
import { entryKey } from "./search-entries";
import type { RefObject } from "react";

export function useSearchOptions({
  activeKey,
  setActiveKey,
  entries,
  inputId,
  isPopupOpen,
  searching,
  resultsRef,
}: {
  activeKey: string | null;
  setActiveKey: (key: string) => void;
  entries: readonly JobFinderGlobalSearchEntry[];
  inputId: string;
  isPopupOpen: boolean;
  searching: boolean;
  resultsRef: RefObject<HTMLDivElement | null>;
}) {
  const resultCount = entries.length;
  // Store matches can insert a whole group above the current choice. The
  // selected row, its accessible name and Enter must all follow the same id.
  const activeIndex = entries.findIndex(
    (entry) => entryKey(entry) === activeKey,
  );
  const highlighted = resultCount === 0 ? -1 : Math.max(0, activeIndex);
  const selected = entries[highlighted];
  const activeOptionId =
    isPopupOpen && highlighted >= 0
      ? `${inputId}-option-${highlighted}`
      : undefined;

  // Pin even the initial choice while waiting for saved jobs.
  useLayoutEffect(() => {
    if (isPopupOpen && searching && activeIndex < 0 && selected) {
      setActiveKey(entryKey(selected));
    }
  }, [activeIndex, isPopupOpen, searching, selected]);

  useLayoutEffect(() => {
    // Input already resets the list to its top. Reading geometry again
    // after each character synchronously lays out all the new results.
    if (highlighted > 0 && activeOptionId)
      document
        .getElementById(activeOptionId)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [highlighted, activeOptionId]);

  function moveActiveOption(nextIndex: number) {
    // Scrolling the first option into view alone leaves its group heading,
    // result count and key hints above the viewport.
    if (nextIndex <= 0 && resultsRef.current) resultsRef.current.scrollTop = 0;
    const entry = entries[Math.max(0, Math.min(nextIndex, entries.length - 1))];
    if (entry) setActiveKey(entryKey(entry));
  }

  return { highlighted, selected, activeOptionId, moveActiveOption };
}
