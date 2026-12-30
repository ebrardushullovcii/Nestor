import { useCallback, useLayoutEffect, useRef } from "react";
import { type JobFinderGlobalSearchEntry } from "./search-entries";
import { entryKey } from "./search-entries";

export function useSearchActivation({
  searching,
  carriedKeys,
  visibleEntries,
  onSelect,
}: {
  searching: boolean;
  carriedKeys: ReadonlySet<string>;
  visibleEntries: readonly JobFinderGlobalSearchEntry[];
  onSelect: (entry: JobFinderGlobalSearchEntry) => void;
}) {
  // The store can return the same forty rows on every prefix. Keep the
  // handlers stable, but always activate the latest committed result.
  const activateRef = useRef(activateEntry);
  useLayoutEffect(() => {
    activateRef.current = activateEntry;
  });
  const choose = useCallback((entry: JobFinderGlobalSearchEntry) => {
    activateRef.current(entry);
  }, []);
  // Opening a row kept from an earlier answer waits for the latest one, then
  // opens that job as the latest answer has it, or nothing if it is gone.
  // Rows from this query's own answer, and screens, open at once.
  const awaitingActivation = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = awaitingActivation.current;
    if (!key || searching) return;
    awaitingActivation.current = null;
    const entry = visibleEntries.find((item) => entryKey(item) === key);
    if (entry) onSelect(entry);
  });

  function activateEntry(entry: JobFinderGlobalSearchEntry) {
    if (searching && carriedKeys.has(entryKey(entry))) {
      awaitingActivation.current = entryKey(entry);
      return;
    }
    onSelect(entry);
  }

  return {
    choose,
    activateEntry,
    clearActivation: () => {
      awaitingActivation.current = null;
    },
  };
}
