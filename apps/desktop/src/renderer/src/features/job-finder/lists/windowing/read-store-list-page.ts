import type { RefObject } from "react";
import type {
  StoreListOptions,
  StoreListPage,
  StoreListState,
} from "./store-list-state";
import { clearedPage, describe, reuseRows, same } from "./store-list-state";

const LIST_PAGE_SIZE = 50;
/** The most rows one read asks for; a refresh of more reads in turns. */
const REFRESH_MAX = 200;
export function createStorePageRead<
  Row extends { id: number },
  Counts,
  Extra extends object,
>(
  session: {
    latest: RefObject<StoreListOptions<Row, Counts, Extra>>;
    current: RefObject<StoreListState<Row, Counts, Extra>>;
    revision: RefObject<number>;
    loadedKey: RefObject<string | null>;
    key: string;
    endHold: () => void;
    publish: (state: StoreListState<Row, Counts, Extra>) => void;
  },
  isValid: (revision: number) => boolean,
) {
  const { latest, current, revision, loadedKey, key, endHold, publish } =
    session;
  return async function read(kind: "rows" | "counts" | "more") {
    const start = revision.current;
    const { load, loadCounts } = latest.current;
    const pageSize = latest.current.pageSize ?? LIST_PAGE_SIZE;
    const before = current.current;
    const valid = () => isValid(start);
    try {
      if (loadCounts && canRefreshCounts(kind, before)) {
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
          limit: append ? pageSize : Math.min(REFRESH_MAX, want - rows.length),
        });
        if (!valid()) return;
        addUniqueRows(rows, page.rows, seen);
        cursor = page.rows.length ? page.nextCursor : null;
      } while (!append && cursor && rows.length < want);
      const next = refreshedPage({ before, page, rows, append });
      loadedKey.current = key;
      endHold();
      if (hasPageChanges(before, next)) publish(next);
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
  };
}

function addUniqueRows<Row extends { id: number }>(
  rows: Row[],
  page: Row[],
  seen: Set<number>,
) {
  for (const row of page) {
    if (!seen.has(row.id)) {
      seen.add(row.id);
      rows.push(row);
    }
  }
}
function hasPageChanges<State extends object>(before: State, next: State) {
  return (
    Object.keys(next).length !== Object.keys(before).length ||
    Object.keys(next).some((name) => {
      const field = name as keyof State;
      return !Object.is(next[field], before[field]);
    })
  );
}

function canRefreshCounts(
  kind: string,
  before: { countsKnown: boolean; error: string | null },
) {
  return kind === "counts" && before.countsKnown && !before.error;
}
function refreshedPage<
  Row extends { id: number },
  Counts,
  Extra extends object,
>(input: {
  before: StoreListState<Row, Counts, Extra>;
  page: StoreListPage<Row, Counts> & Extra;
  rows: Row[];
  append: boolean;
}): StoreListState<Row, Counts, Extra> {
  const { before, page, rows, append } = input;
  return {
    ...page,
    rows: append ? rows : reuseRows(before.rows, rows),
    counts: same(before.counts, page.counts) ? before.counts : page.counts,
    loading: false,
    error: null,
    countsKnown: true,
    stale: false,
    holdExpired: false,
  };
}
