import type { JobChange, JobStageCounts } from "@nestor/contracts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";

/** One page of any store-backed list: `list_jobs`, `list_shortlisted`, … */
export interface StoreListPage<Row, Counts = JobStageCounts> {
  rows: Row[];
  nextCursor: string | null;
  total: number;
  totalCapped: boolean;
  counts: Counts;
}

export type StoreListState<
  Row,
  Counts = JobStageCounts,
  Extra extends object = object,
> = StoreListPage<Row, Counts> &
  Partial<Extra> & {
    /** True until the first page of this list arrives. */
    loading: boolean;
    error: string | null;
    /**
     * Whether `counts` were read at all. Until a first page arrives they are
     * placeholders, and a failed first read leaves them unknown: shown as
     * "–", never as 0.
     */
    countsKnown: boolean;
    /**
     * The rows, counts and extras are the previous query's, kept drawn
     * while this query's first page is read (`holdKey`). `loading` is true
     * meanwhile: nothing here describes the new query yet.
     */
    stale: boolean;
    /**
     * A held page was let go because the new one took longer than
     * `HOLD_MS`: whatever stands in for it paints at once, not after a
     * second wait.
     */
    holdExpired: boolean;
  };

export const LIST_PAGE_SIZE = 50;
/** The most rows one read asks for; a refresh of more reads in turns. */
const REFRESH_MAX = 200;
/** Changes arrive in bursts during a search; refetch at most this often. */
const REFRESH_GAP_MS = 400;
/**
 * How long a held page stays up while the next query is read: the
 * loading placeholder's own wait. A read that usually lands within a frame
 * never blanks the list; a slow one shows the placeholder, never the old
 * rows as if they answered the new query.
 */
export const HOLD_MS = 120;

const EMPTY_COUNTS: JobStageCounts = {
  found: 0,
  hidden: 0,
  shortlisted: 0,
  resume: 0,
  applied: 0,
};

function describe(error: unknown): string {
  return error instanceof Error ? error.message : "Could not load the list.";
}

/** Deep equality of plain data read over IPC: rows, counts. */
function same(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (
    typeof left !== "object" ||
    typeof right !== "object" ||
    left === null ||
    right === null ||
    Array.isArray(left) !== Array.isArray(right)
  )
    return false;
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => same(a[key], b[key]))
  );
}

/**
 * The new rows, keeping each unchanged row's old object (and the old array
 * when nothing changed), so memoized rows skip the render.
 */
function reuseRows<Row extends { id: number }>(
  before: readonly Row[],
  after: Row[],
): Row[] {
  const old = new Map(before.map((row) => [row.id, row]));
  let changed = before.length !== after.length;
  const rows = after.map((row, index) => {
    const kept = old.get(row.id);
    if (kept && same(kept, row)) {
      if (before[index] !== kept) changed = true;
      return kept;
    }
    changed = true;
    return row;
  });
  return changed ? rows : (before as Row[]);
}

/** The same list with no page yet: a new query's first read is under way. */
function clearedPage<State extends StoreListState<unknown, unknown>>(
  state: State,
): State {
  return {
    ...state,
    rows: [],
    nextCursor: null,
    total: 0,
    totalCapped: false,
    loading: true,
    error: null,
    stale: false,
    holdExpired: false,
  };
}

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
>(options: {
  key: string;
  load: (page: {
    cursor: string | null;
    limit: number;
  }) => Promise<StoreListPage<Row, Counts> & Extra>;
  refreshOn?: (change: JobChange) => boolean | "counts" | "immediate";
  loadCounts?: () => Promise<Counts>;
  /** Counts before the first page arrives; job stage counts by default. */
  emptyCounts?: Counts;
  /** Keep the visible rows still while a person edits a detail form. */
  pauseUpdates?: boolean;
  /** Rows in the first page and each page after it; 50 by default. */
  pageSize?: number;
  /**
   * The list apart from its filters (its tab, its scope). A new `key` with
   * the same `holdKey` keeps the shown page drawn, marked `stale`, until
   * the new first page arrives (at most `HOLD_MS`), so changing a filter
   * never blanks the list for a frame. Without it, a new key starts over.
   */
  holdKey?: string | undefined;
}) {
  const { key } = options;
  type State = StoreListState<Row, Counts, Extra>;
  type Read = "rows" | "counts" | "more";
  const latest = useRef(options);
  const [state, setState] = useState<State>(() => {
    // No page yet, so none of its extra fields.
    const empty: StoreListState<Row, Counts> = {
      rows: [],
      nextCursor: null,
      total: 0,
      totalCapped: false,
      counts: options.emptyCounts ?? (EMPTY_COUNTS as Counts),
      loading: true,
      error: null,
      countsKnown: false,
      stale: false,
      holdExpired: false,
    };
    return empty as State;
  });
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
  const reader = useRef<{
    refresh: () => Promise<void>;
    loadMore: () => Promise<void>;
    resume: () => void;
  } | null>(null);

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

  // A kept route owns a reader only while visible. A different query gets a
  // fresh queue and cursor, independent of any obsolete IPC still returning.
  useEffectWhileKeptRouteShown(() => {
    let live = true;
    let pending: "rows" | "counts" | null = null;
    let more = false;
    let paging = false;
    let running: Promise<void> | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastChangeRead = 0;

    async function read(kind: Read) {
      const start = revision.current;
      const { load, loadCounts } = latest.current;
      const pageSize = latest.current.pageSize ?? LIST_PAGE_SIZE;
      const before = current.current;
      const valid = () => {
        if (!live || start !== revision.current) return false;
        if (!latest.current.pauseUpdates) return true;
        pending = "rows";
        return false;
      };
      try {
        if (
          kind === "counts" &&
          loadCounts &&
          before.countsKnown &&
          !before.error
        ) {
          const counts = await loadCounts();
          if (valid() && !same(before.counts, counts))
            publish({ ...before, counts });
          return;
        }
        const append = kind === "more";
        const rows = append ? [...before.rows] : [];
        const seen = new Set(rows.map((row) => row.id));
        // A held page is another query's: read a first page, not its length.
        const want = Math.max(pageSize, before.stale ? 0 : before.rows.length);
        let cursor = append ? before.nextCursor : null;
        let page: StoreListPage<Row, Counts> & Extra;
        do {
          page = await load({
            cursor,
            limit: append
              ? pageSize
              : Math.min(REFRESH_MAX, want - rows.length),
          });
          if (!valid()) return;
          for (const row of page.rows) {
            if (!seen.has(row.id)) {
              seen.add(row.id);
              rows.push(row);
            }
          }
          cursor = page.rows.length ? page.nextCursor : null;
        } while (!append && cursor && rows.length < want);

        const next: State = {
          ...page,
          rows: append ? rows : reuseRows(before.rows, rows),
          counts: same(before.counts, page.counts)
            ? before.counts
            : page.counts,
          loading: false,
          error: null,
          countsKnown: true,
          stale: false,
          holdExpired: false,
        };
        loadedKey.current = key;
        endHold();
        if (
          Object.keys(next).length !== Object.keys(before).length ||
          Object.keys(next).some((name) => {
            const field = name as keyof State;
            return !Object.is(next[field], before[field]);
          })
        )
          publish(next);
      } catch (error) {
        if (valid()) {
          endHold();
          // A held page never stands beside the new query's error.
          publish({
            ...(before.stale ? clearedPage(before) : before),
            loading: false,
            error: describe(error),
          });
        }
      }
    }

    // At most one read and one trailing invalidation. A scroll during a
    // refresh uses its new cursor. A refresh during a scroll keeps that page.
    function drain(): Promise<void> {
      if (running) return running;
      if (!live || latest.current.key !== key || latest.current.pauseUpdates)
        return Promise.resolve();
      const kind =
        more && current.current.nextCursor ? "more" : timer ? null : pending;
      more = false;
      if (!kind) return Promise.resolve();
      paging = kind === "more";
      if (!paging) {
        pending = null;
        if (!current.current.loading) lastChangeRead = Date.now();
      }
      running = read(kind).then(() => {
        running = null;
        paging = false;
        return drain();
      });
      return running;
    }

    const refresh = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = "rows";
      return drain();
    };
    reader.current = {
      refresh,
      loadMore: () => {
        if (
          !paging &&
          current.current.nextCursor &&
          !current.current.stale &&
          !latest.current.pauseUpdates
        )
          more = true;
        return drain();
      },
      resume: () => void drain(),
    };
    onShownChange.current = (change) => {
      const scope =
        latest.current.refreshOn?.(change) ?? change.stages.length > 0;
      if (!scope) return;
      if (scope === "immediate") {
        if (running && !paging) revision.current++;
        void refresh();
        return;
      }
      if (pending) {
        if (scope === true) pending = "rows";
        return;
      }
      pending = scope === true ? "rows" : "counts";
      if (latest.current.pauseUpdates) return;
      timer = setTimeout(
        () => {
          timer = null;
          void drain();
        },
        Math.max(0, lastChangeRead + REFRESH_GAP_MS - Date.now()),
      );
    };
    const dirty = dirtyWhileHidden.current;
    dirtyWhileHidden.current = null;
    if (
      loadedKey.current !== key ||
      current.current.error !== null ||
      dirty === "rows"
    ) {
      void refresh();
    } else if (dirty === "counts") {
      pending = "counts";
      void drain();
    }
    return () => {
      live = false;
      if (running || pending === "rows") dirtyWhileHidden.current = "rows";
      else if (pending === "counts" && dirtyWhileHidden.current === null)
        dirtyWhileHidden.current = "counts";
      onShownChange.current = null;
      reader.current = null;
      if (timer) clearTimeout(timer);
    };
  }, [key, publish, endHold]);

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

export type StoreList<Row extends { id: number }> = ReturnType<
  typeof useStoreList<Row>
>;
