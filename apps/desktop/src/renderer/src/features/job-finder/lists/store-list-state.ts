import type { JobChange, JobStageCounts } from "@nestor/contracts";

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
export function describe(error: unknown): string {
  return error instanceof Error ? error.message : "Could not load the list.";
}

/** Deep equality of plain data read over IPC: rows, counts. */
export function same(left: unknown, right: unknown): boolean {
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
export function reuseRows<Row extends { id: number }>(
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
export function clearedPage<State extends StoreListState<unknown, unknown>>(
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
export function initialStoreList<Row, Counts, Extra extends object>(
  emptyCounts: Counts | undefined,
): StoreListState<Row, Counts, Extra> {
  // No page yet, so none of its extra fields.
  const empty: StoreListState<Row, Counts> = {
    rows: [],
    nextCursor: null,
    total: 0,
    totalCapped: false,
    counts: emptyCounts ?? (EMPTY_COUNTS as Counts),
    loading: true,
    error: null,
    countsKnown: false,
    stale: false,
    holdExpired: false,
  };
  return empty as StoreListState<Row, Counts, Extra>;
}
export interface StoreListOptions<
  Row extends { id: number },
  Counts,
  Extra extends object,
> {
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
}
