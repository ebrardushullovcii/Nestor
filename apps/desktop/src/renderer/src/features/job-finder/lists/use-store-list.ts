import type { JobChange, JobStageCounts } from "@nestor/contracts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { StoreListOptions, StoreListState } from "./store-list-state";
import { clearedPage, HOLD_MS, initialStoreList } from "./store-list-state";
import type { StoreListReader } from "./use-store-list-reader";
import { useStoreListReader } from "./use-store-list-reader";

export { HOLD_MS } from "./store-list-state";
/**
 * Any list read from the job store: the first page, more pages as the person
 * scrolls, and a quiet refetch of what is on screen when a `jobs:changed`
 * event touches it. Rows a move takes away leave at once (`removeRows`).
 *
 * `key` names the list's query; a new key starts the list over, or, with
 * the same `holdKey`, keeps the shown page up (`stale`) until its own
 * first page arrives. `load`
 * fetches one page from a cursor. `refreshOn` decides which changes matter
 * and can request just the tab counts when the rows are unaffected.
 * An immediate refresh supersedes any queued background change.
 */
export function useStoreList<
  Row extends { id: number },
  Counts = JobStageCounts,
  /** Whatever else a page carries, e.g. `belowFloor`; kept from the last page. */
  Extra extends object = object,
>(options: StoreListOptions<Row, Counts, Extra>) {
  const { key } = options;
  type State = StoreListState<Row, Counts, Extra>;
  const latest = useRef(options);
  const [state, setState] = useState<State>(() =>
    initialStoreList<Row, Counts, Extra>(options.emptyCounts),
  );
  // A queued read may start before React renders the preceding page. Publish
  // the cursor and rows together so it always sees the committed prefix.
  const current = useRef(state);
  const publish = useCallback((next: State) => {
    current.current = next;
    setState(next);
  }, []);
  const revision = useRef(0);
  const loadedKey = useRef<string | null>(null);
  const dirtyWhileHidden = useRef<"rows" | "counts" | null>(null);
  const onShownChange = useRef<((change: JobChange) => void) | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endHold = useCallback(() => {
    if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    holdTimer.current = null;
  }, []);
  useEffect(() => endHold, [endHold]);
  const reader = useRef<StoreListReader | null>(null);
  // Whether a new key keeps the shown page up: the same list (`holdKey`)
  // with a page that answered its query, or one already held.
  const holds = (shown: State) =>
    options.holdKey !== undefined &&
    latest.current.holdKey === options.holdKey &&
    (shown.stale || (!shown.loading && shown.error === null));
  // The render that brings a new key runs before the effect below: it
  // already says the rows are not this query's, so nothing reads the held
  // page (or its counts) as the new query's answer.
  const keyChanging = latest.current.key !== key;
  const holdingNow = keyChanging && holds(current.current);

  useLayoutEffect(() => {
    if (latest.current.key !== key) {
      revision.current++;
      loadedKey.current = null;
      dirtyWhileHidden.current = null;
      const shown = current.current;
      const hold = holds(shown);
      endHold();
      if (hold) {
        if (!shown.stale) publish({ ...shown, loading: true, stale: true });
        holdTimer.current = setTimeout(() => {
          holdTimer.current = null;
          if (current.current.stale)
            publish({ ...clearedPage(current.current), holdExpired: true });
        }, HOLD_MS);
      } else {
        publish(clearedPage(shown));
      }
    }
    latest.current = options;
  });
  useEffect(() => {
    if (!options.pauseUpdates) reader.current?.resume();
  }, [options.pauseUpdates]);

  // One change subscription for the component's lifetime: forwards directly
  // while shown, and records only a dirty flag (zero IPC, zero re-renders)
  // while kept hidden so returning with no changes skips redundant reloads.
  useEffect(() => {
    return window.nestor.jobs.onChange((change) => {
      if (onShownChange.current) {
        onShownChange.current(change);
        return;
      }
      const scope =
        latest.current.refreshOn?.(change) ?? change.stages.length > 0;
      if (!scope) return;
      if (scope === true || scope === "immediate") {
        dirtyWhileHidden.current = "rows";
      } else if (dirtyWhileHidden.current === null) {
        dirtyWhileHidden.current = "counts";
      }
    });
  }, []);

  useStoreListReader({
    latest,
    current,
    revision,
    loadedKey,
    dirtyWhileHidden,
    onShownChange,
    reader,
    key,
    publish,
    endHold,
  });
  const refresh = useCallback(
    () => reader.current?.refresh() ?? Promise.resolve(),
    [],
  );
  const loadMore = useCallback(
    () => reader.current?.loadMore() ?? Promise.resolve(),
    [],
  );

  /** Takes rows out at once after a move; the next refetch confirms it. */
  const removeRows = useCallback(
    (moved: (id: number) => boolean) => {
      const before = current.current;
      const rows = before.rows.filter((row) => !moved(row.id));
      // An earlier read must not put an optimistically removed row back.
      // Held rows are another query's: the read for this one goes on, and
      // the move's own change reads the list again after it.
      if (!before.stale) revision.current++;
      publish({
        ...before,
        rows,
        total: Math.max(0, before.total - (before.rows.length - rows.length)),
      });
    },
    [publish],
  );

  return {
    ...state,
    loading: state.loading || keyChanging,
    stale: state.stale || holdingNow,
    loadMore,
    refresh,
    removeRows,
  };
}
