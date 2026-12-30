import { changesApplicationStatus } from "@nestor/contracts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type JobFinderGlobalSearchEntry } from "./search-entries";
import { entryKey } from "./search-entries";
/** Finds more entries for a query, such as saved jobs from the job store. */
export type JobFinderGlobalSearchMore = (query: string) => Promise<{
  entries: readonly JobFinderGlobalSearchEntry[];
  /** Part of the search could not be read; `entries` is what came back. */
  incomplete: boolean;
  /** None of it could be read. */
  failed: boolean;
  /** The store held back further matches; `entries` is not all of them. */
  limited?: boolean;
}>;

export type JobFinderGlobalSearchFound = Awaited<
  ReturnType<JobFinderGlobalSearchMore>
>;
/**
 * Whether a saved job found for an earlier query still visibly matches every
 * word of the current one. Only such rows stay on screen while the store
 * reads the newer query, so a longer query never drops the row it matches.
 */
function stillMatches(entry: JobFinderGlobalSearchEntry, query: string) {
  const text = [entry.title, entry.subtitle, ...entry.metadata]
    .join(" ")
    .toLocaleLowerCase();
  return query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/u)
    .every((word) => text.includes(word));
}

export function useSavedJobSearch({
  query,
  isQueryLongEnough,
  isPopupDismissed,
  searchMore,
}: {
  query: string;
  isQueryLongEnough: boolean;
  isPopupDismissed: boolean;
  searchMore: JobFinderGlobalSearchMore | undefined;
}) {
  // The last store answer for the latest query at the time it landed. It is
  // kept while a newer read runs, so rows that still match stay in place.
  const [landed, setLanded] = useState<{
    raw: string;
    searchMore: JobFinderGlobalSearchMore | undefined;
    found: JobFinderGlobalSearchFound;
  } | null>(null);
  const [pending, setPending] = useState(false);
  // Start the store read on input, with at most one IPC in flight. The
  // request itself distinguishes e.g. A → B → A and retries of the same text.
  type Request = {
    raw: string;
    searchMore: JobFinderGlobalSearchMore | undefined;
  };
  const latest = useRef<Request | null>(null);
  const inFlight = useRef(false);
  const previousEntries = useRef<readonly JobFinderGlobalSearchEntry[]>([]);

  const dispatchSearch = useCallback(
    // `quiet`: the same query read again because something changed. The
    // rows on screen stay as the answer until the new one lands.
    (raw: string, quiet = false) => {
      latest.current = { raw, searchMore };
      if (!quiet) setPending(Boolean(searchMore) && raw.trim().length >= 2);
      if (inFlight.current) return;

      async function readLatest() {
        inFlight.current = true;
        let request = latest.current;
        while (request?.searchMore && request.raw.trim().length >= 2) {
          let found;
          try {
            found = await request.searchMore(request.raw.trim());
          } catch {
            found = { entries: [], incomplete: true, failed: true };
          }
          if (latest.current === request) {
            const previous = previousEntries.current;
            const entries = found.entries.map((entry, index) => {
              const old = previous[index];
              return old &&
                old.id === entry.id &&
                old.kind === entry.kind &&
                old.title === entry.title &&
                old.subtitle === entry.subtitle &&
                old.href === entry.href &&
                !old.metadata.length &&
                !entry.metadata.length
                ? old
                : entry;
            });
            previousEntries.current = entries;
            setLanded({
              raw: request.raw,
              searchMore: request.searchMore,
              found: { ...found, entries },
            });
            setPending(false);
            break;
          }
          request = latest.current;
        }
        inFlight.current = false;
      }
      void readLatest();
    },
    [searchMore],
  );

  useLayoutEffect(
    () => () => {
      latest.current = null;
    },
    [],
  );
  useLayoutEffect(() => {
    // Also invalidate a read if the host changes the store or clears the field.
    if (
      latest.current?.raw !== query ||
      latest.current.searchMore !== searchMore
    ) {
      dispatchSearch(query);
    }
  }, [dispatchSearch, query, searchMore]);

  // An open search keeps its rows current. A job's status shows beside it,
  // so when an application moves on (sent, stopped, archived) the list is
  // read again: quietly, once for changes that arrive together, and with
  // the chosen row still chosen (it is followed by its key).
  const refreshOpenSearch = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    refreshOpenSearch.current = () => {
      if (!isPopupDismissed && isQueryLongEnough && searchMore)
        dispatchSearch(query, true);
    };
  });
  useEffect(() => {
    const jobs = (window.nestor as Partial<typeof window.nestor> | undefined)
      ?.jobs;
    if (typeof jobs?.onChange !== "function") return undefined;
    let timer: number | null = null;
    const unsubscribe = jobs.onChange((change) => {
      if (timer !== null || !changesApplicationStatus(change)) return;
      timer = window.setTimeout(() => {
        timer = null;
        refreshOpenSearch.current();
      }, 150);
    });
    return () => {
      unsubscribe();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  const sameStore = landed !== null && landed.searchMore === searchMore;
  // The answer for exactly this query, once the latest read has landed.
  const fresh =
    sameStore && !pending && landed.raw === query ? landed.found : null;
  const searching = Boolean(searchMore) && isQueryLongEnough && !fresh;
  // While the newer read runs: the earlier answer's rows that still match.
  const carried = useMemo(
    () =>
      searching && sameStore && !landed.found.failed
        ? landed.found.entries.filter((entry) => stillMatches(entry, query))
        : [],
    [landed, query, sameStore, searching],
  );
  const carriedKeys = useMemo(() => new Set(carried.map(entryKey)), [carried]);
  const foundEntries = fresh ? fresh.entries : carried;
  // A store warning stays put while the next read runs instead of blinking
  // out and back on every keystroke.
  const more = fresh ?? (searching && sameStore ? landed.found : null);
  return { dispatchSearch, searching, carriedKeys, foundEntries, more, fresh };
}
