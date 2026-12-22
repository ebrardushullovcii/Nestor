import { changesApplicationStatus } from "@nestor/contracts";
import { Input } from "@renderer/components/ui/input";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { SearchX, X } from "lucide-react";
import {
  JOB_FINDER_GLOBAL_SEARCH_LABEL,
  searchJobFinderEntries,
  type JobFinderGlobalSearchEntry,
  type JobFinderGlobalSearchKind,
} from "../lib/job-finder-global-search";
import { useJobFinderOverlayOwnership } from "../lib/job-finder-overlay-ownership";
import {
  JOB_FINDER_ROUTE_PATHS,
  JOB_FINDER_SETTINGS_AI_HREF,
} from "../lib/job-finder-route-hrefs";
import {
  eventMatchesJobFinderShortcut,
  isImeComposingEvent,
} from "../lib/job-finder-shortcuts";
import "./job-finder-global-search.css";

// Re-exported for screens and tests that name the palette.
export { JOB_FINDER_GLOBAL_SEARCH_LABEL };

const kindLabels: Record<JobFinderGlobalSearchKind, string> = {
  application: "Applications",
  job: "Jobs",
  screen: "Go to",
};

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

type JobFinderGlobalSearchFound = Awaited<
  ReturnType<JobFinderGlobalSearchMore>
>;

/**
 * How long a store read may run before the palette says it is searching.
 * A read normally lands well inside this, so the status line does not flash
 * "Searching" between two counts on every keystroke.
 */
export const JOB_FINDER_GLOBAL_SEARCH_SLOW_MS = 200;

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

const RECENT_KEY = "nestor.workspace-search.recent.v1";

/**
 * Every screen and the settings people reach for most, offered the moment
 * ⌘K opens: an empty search is a launcher, never a blank box waiting for
 * two characters.
 */
const GO_TO_ENTRIES: readonly JobFinderGlobalSearchEntry[] = [
  ["home", "Home", "Your next step", "/job-finder/home"],
  ["discovery", "Find jobs", "Search and triage", JOB_FINDER_ROUTE_PATHS.discovery],
  ["review-queue", "Shortlisted", "Resumes and applying", JOB_FINDER_ROUTE_PATHS.reviewQueue],
  ["needs-you", "Needs you", "Questions and steps waiting on you", "/job-finder/actions"],
  ["applications", "Applications", "Where each application stands", JOB_FINDER_ROUTE_PATHS.applications],
  ["schedule", "Schedule", "Interviews, assignments and follow-ups", JOB_FINDER_ROUTE_PATHS.schedule],
  ["profile", "Profile", "Experience and documents", JOB_FINDER_ROUTE_PATHS.profile],
  ["job-sources", "Job sites", "Profile · Manage job sites", JOB_FINDER_ROUTE_PATHS.profileSources],
  ["settings", "Settings", "Applying, AI, appearance", JOB_FINDER_ROUTE_PATHS.settings],
  ["settings-ai", "AI behavior", "Settings · provider, model and API key", JOB_FINDER_SETTINGS_AI_HREF],
].map(([id, title, subtitle, href]) => ({
  href: href!,
  id: `screen:go:${id}`,
  kind: "screen" as const,
  metadata: [],
  subtitle: subtitle!,
  title: title!,
}));

/** Quiet shortcuts for frequent scale workflows, shown only inside ⌘K. */
const QUICK_ACTION_ENTRIES: readonly JobFinderGlobalSearchEntry[] = [
  [
    "sites-attention",
    "Job sites needing attention",
    "Failing or signed-out sites",
    `${JOB_FINDER_ROUTE_PATHS.profileSources}&show=needs_attention`,
  ],
  [
    "ready-to-send",
    "Ready to send",
    "Filled forms waiting for Send",
    "/job-finder/actions?group=ready",
  ],
  [
    "quiet-14",
    "Quiet 14+ days",
    "No reply for 14+ days",
    `${JOB_FINDER_ROUTE_PATHS.applications}?applications=${encodeURIComponent(
      JSON.stringify({
        statuses: [],
        tag: null,
        company: null,
        text: "",
        due: false,
        quietForDays: 14,
        archived: false,
      }),
    )}`,
  ],
].map(([id, title, subtitle, href]) => ({
  href: href!,
  id: `screen:quick:${id}`,
  kind: "screen" as const,
  metadata: [],
  subtitle: subtitle!,
  title: title!,
}));
const RECENT_MAX = 5;
const entryKey = (entry: JobFinderGlobalSearchEntry) =>
  `${entry.kind}:${entry.id}`;

function readRecent(): string[] {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(RECENT_KEY) ?? "[]",
    );
    return Array.isArray(stored)
      ? stored.filter((key): key is string => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}

function rememberRecent(entry: JobFinderGlobalSearchEntry): void {
  try {
    const key = entryKey(entry);
    const next = [key, ...readRecent().filter((item) => item !== key)].slice(
      0,
      RECENT_MAX,
    );
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch {
    // Without storage there is simply no recent list.
  }
}

export function JobFinderGlobalSearch(props: {
  entries: readonly JobFinderGlobalSearchEntry[];
  onNavigate: (entry: JobFinderGlobalSearchEntry) => void;
  searchMore?: JobFinderGlobalSearchMore;
  resultsLayout?: "overlay" | "in-flow";
}) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const listboxId = `${inputId}-listbox`;
  const scopeHelpId = `${inputId}-scope-help`;
  const keysHelpId = `${inputId}-keys-help`;
  const [query, setQuery] = useState("");
  const [isPopupDismissed, setIsPopupDismissed] = useState(false);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const isQueryLongEnough = query.trim().length >= 2;
  const { searchMore } = props;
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
  const groups = useMemo(
    () =>
      isQueryLongEnough
        ? searchJobFinderEntries(props.entries, query, {
            found: foundEntries,
          })
        : [],
    [query, isQueryLongEnough, foundEntries, props.entries],
  );
  const incomplete = more?.incomplete;
  const visibleEntries = useMemo(
    () => groups.flatMap((group) => [...group.entries]),
    [groups],
  );
  // The store can return the same forty rows on every prefix. Keep the
  // handlers stable, but always activate the latest committed result.
  const activateRef = useRef(activateEntry);
  useLayoutEffect(() => {
    activateRef.current = activateEntry;
  });
  const choose = useCallback((entry: JobFinderGlobalSearchEntry) => {
    activateRef.current(entry);
  }, []);
  const groupOffsets = useMemo(() => {
    let offset = 0;
    return groups.map((group) => {
      const start = offset;
      offset += group.entries.length;
      return start;
    });
  }, [groups]);
  const resultCount = visibleEntries.length;
  // The list shows at most 40 rows, and the store at most a few per stage:
  // the count says so instead of passing a cut list off as every match.
  const limited = useMemo(() => {
    if (!isQueryLongEnough) return false;
    if (fresh?.limited) return true;
    // Only a full list can have clipped local commands. In particular,
    // avoid filtering the same commands twice on each pending store read.
    if (resultCount < 40) return false;
    const local = searchJobFinderEntries(props.entries, query, {
      limit: 200,
    }).reduce((sum, group) => sum + group.entries.length, 0);
    return local + foundEntries.length > resultCount;
  }, [
    foundEntries.length,
    fresh,
    isQueryLongEnough,
    props.entries,
    query,
    resultCount,
  ]);
  const isPopupOpen = !isPopupDismissed && isQueryLongEnough;
  // Store matches can insert a whole group above the current choice. The
  // selected row, its accessible name and Enter must all follow the same id.
  const activeIndex = visibleEntries.findIndex(
    (entry) => entryKey(entry) === activeKey,
  );
  const highlighted = resultCount === 0 ? -1 : Math.max(0, activeIndex);
  const selected = visibleEntries[highlighted];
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

  // "Searching" only once a read is actually slow. Until then the status
  // line keeps its last settled words, so it never flashes between counts.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!searching) {
      setSlow(false);
      return undefined;
    }
    const timer = setTimeout(
      () => setSlow(true),
      JOB_FINDER_GLOBAL_SEARCH_SLOW_MS,
    );
    return () => clearTimeout(timer);
  }, [searching]);
  const settledStatus =
    incomplete && resultCount === 0
      ? null
      : limited
        ? `Showing ${resultCount} ${resultCount === 1 ? "match" : "matches"} · keep typing to narrow`
        : `${resultCount} ${resultCount === 1 ? "result" : "results"}`;
  const lastSettledStatus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!isQueryLongEnough) lastSettledStatus.current = null;
    else if (!searching) lastSettledStatus.current = settledStatus;
  }, [isQueryLongEnough, searching, settledStatus]);
  const status = !searching
    ? settledStatus
    : slow
      ? "Searching your saved jobs…"
      : lastSettledStatus.current;

  // Opening a row kept from an earlier answer waits for the latest one, then
  // opens that job as the latest answer has it, or nothing if it is gone.
  // Rows from this query's own answer, and screens, open at once.
  const awaitingActivation = useRef<string | null>(null);
  useLayoutEffect(() => {
    const key = awaitingActivation.current;
    if (!key || searching) return;
    awaitingActivation.current = null;
    const entry = visibleEntries.find((item) => entryKey(item) === key);
    if (entry) selectEntry(entry);
  });

  function activateEntry(entry: JobFinderGlobalSearchEntry) {
    if (searching && carriedKeys.has(entryKey(entry))) {
      awaitingActivation.current = entryKey(entry);
      return;
    }
    selectEntry(entry);
  }

  // What was opened from here lately, still in the workspace: shown while
  // nothing is typed, so the empty search is a way back, not a blank box.
  const [recentVersion, setRecentVersion] = useState(0);
  const recent = useMemo(() => {
    const byKey = new Map(
      props.entries.map((entry) => [entryKey(entry), entry]),
    );
    return readRecent()
      .map((key) => byKey.get(key))
      .filter((entry): entry is JobFinderGlobalSearchEntry => Boolean(entry));
  }, [props.entries, recentVersion]);

  function selectEntry(entry: JobFinderGlobalSearchEntry) {
    rememberRecent(entry);
    setRecentVersion((version) => version + 1);
    props.onNavigate(entry);
    setQuery("");
    setActiveKey(null);
    setIsPopupDismissed(false);
  }

  function handleQueryChange(nextQuery: string) {
    awaitingActivation.current = null;
    if (resultsRef.current) resultsRef.current.scrollTop = 0;
    const clipped = nextQuery.slice(0, 200);
    setQuery(clipped);
    setActiveKey(null);
    setIsPopupDismissed(false);
    dispatchSearch(clipped);
  }

  function dismissPopup() {
    awaitingActivation.current = null;
    setIsPopupDismissed(true);
    setActiveKey(null);
  }

  function moveActiveOption(nextIndex: number) {
    // Scrolling the first option into view alone leaves its group heading,
    // result count and key hints above the viewport.
    if (nextIndex <= 0 && resultsRef.current) resultsRef.current.scrollTop = 0;
    const entry =
      visibleEntries[
        Math.max(0, Math.min(nextIndex, visibleEntries.length - 1))
      ];
    if (entry) setActiveKey(entryKey(entry));
  }

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    // IME composition owns the keyboard until the candidate string commits;
    // navigation or selection keys must never fire mid-composition.
    if (event.defaultPrevented || isImeComposingEvent(event.nativeEvent)) {
      return;
    }
    if (!isPopupOpen) {
      return;
    }
    if (event.key === "Escape") {
      // Only a standalone combobox has a separate popup to dismiss. Results
      // inside the palette belong to the dialog, which owns Escape.
      if (props.resultsLayout === "in-flow") return;
      event.preventDefault();
      dismissPopup();
      return;
    }
    if (visibleEntries.length === 0) {
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActiveOption(highlighted + 1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActiveOption(highlighted - 1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      moveActiveOption(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      moveActiveOption(visibleEntries.length - 1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (selected) {
        activateEntry(selected);
      }
    }
  }

  return (
    <section
      className="relative grid gap-2"
      aria-labelledby={`${inputId}-label`}
    >
      <label
        className="text-(length:--text-tiny) tracking-(--tracking-label) text-foreground-muted"
        data-title-role="dialog"
        htmlFor={inputId}
        id={`${inputId}-label`}
      >
        {JOB_FINDER_GLOBAL_SEARCH_LABEL}
      </label>
      <p className="sr-only" id={scopeHelpId}>
        Everything saved on this device is searchable.
      </p>
      <p className="sr-only" id={keysHelpId}>
        Type at least two characters. Use the up and down arrows to move and
        Enter to open.
        {props.resultsLayout === "in-flow"
          ? " Escape closes search."
          : " Escape hides results."}
      </p>
      <Input
        ref={inputRef}
        aria-activedescendant={activeOptionId}
        aria-autocomplete="list"
        aria-busy={isPopupOpen && searching}
        aria-controls={isPopupOpen && resultCount > 0 ? listboxId : undefined}
        aria-describedby={`${scopeHelpId} ${keysHelpId}`}
        aria-expanded={isPopupOpen && resultCount > 0}
        autoComplete="off"
        // A native search field also claims Escape to clear its value.
        inputMode="search"
        enterKeyHint="search"
        id={inputId}
        onChange={(event) => handleQueryChange(event.target.value)}
        onKeyDown={handleInputKeyDown}
        placeholder="Search jobs, applications, or a screen"
        role="combobox"
        type="text"
        value={query}
      />
      {!isQueryLongEnough && query.trim() !== "" ? (
        <p className="px-1 text-xs text-foreground-muted">
          Type at least two characters to search.
        </p>
      ) : null}
      {!isPopupOpen &&
      props.resultsLayout === "in-flow" &&
      query.trim() === "" &&
      recent.length > 0 ? (
        <section
          aria-label="Recent"
          className="grid gap-1 border-t border-(--surface-panel-border) pt-2"
          data-job-finder-global-search-recent
        >
          <p className="px-2 pt-1 text-xs font-semibold text-foreground-soft">
            Recent
          </p>
          {recent.map((entry) => (
            <button
              className="grid w-full min-w-0 rounded-(--radius-field) px-3 py-2 text-left transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:outline-none focus-ring"
              key={entryKey(entry)}
              onClick={() => selectEntry(entry)}
              type="button"
            >
              <strong className="min-w-0 truncate text-sm text-(--text-headline)">
                {entry.title}
              </strong>
              <span className="min-w-0 truncate text-xs text-foreground-muted">
                {entry.subtitle}
              </span>
            </button>
          ))}
        </section>
      ) : null}
      {!isPopupOpen &&
      props.resultsLayout === "in-flow" &&
      query.trim() === "" ? (
        <section
          aria-label="Go to"
          className="grid gap-1 border-t border-(--surface-panel-border) pt-2"
          data-job-finder-global-search-go-to
        >
          <p className="px-2 pt-1 text-xs font-semibold text-foreground-soft">
            Go to
          </p>
          <div className="grid grid-cols-1 gap-x-1 sm:grid-cols-2">
            {GO_TO_ENTRIES.map((entry) => (
              <button
                className="grid w-full min-w-0 rounded-(--radius-field) px-3 py-2 text-left transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:outline-none focus-ring"
                key={entry.id}
                onClick={() => {
                  props.onNavigate(entry);
                  setQuery("");
                  setActiveKey(null);
                }}
                type="button"
              >
                <strong className="min-w-0 truncate text-sm text-(--text-headline)">
                  {entry.title}
                </strong>
                <span
                  className="min-w-0 truncate text-xs text-foreground-muted"
                  title={entry.subtitle}
                >
                  {entry.subtitle}
                </span>
              </button>
            ))}
          </div>
          <p className="px-2 pt-2 text-xs font-semibold text-foreground-soft">
            Quick views
          </p>
          <div className="grid grid-cols-1 gap-x-1 sm:grid-cols-2">
            {QUICK_ACTION_ENTRIES.map((entry) => (
              <button
                className="grid w-full min-w-0 rounded-(--radius-field) px-3 py-2 text-left transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:outline-none focus-ring"
                key={entry.id}
                onClick={() => {
                  props.onNavigate(entry);
                  setQuery("");
                  setActiveKey(null);
                }}
                type="button"
              >
                <strong className="min-w-0 truncate text-sm text-(--text-headline)">
                  {entry.title}
                </strong>
                <span className="min-w-0 truncate text-xs text-foreground-muted">
                  {entry.subtitle}
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}
      {isPopupOpen ? (
        <div
          className={
            props.resultsLayout === "in-flow"
              ? // Inside the search dialog the results are the dialog's own
                // body: no second box and shadow inside the first.
                "relative max-h-[min(32rem,calc(100dvh-13rem))] overflow-y-auto border-t border-(--surface-panel-border) pt-2"
              : "surface-panel-shell absolute left-0 right-0 top-full z-40 mt-2 max-h-[min(32rem,calc(100dvh-14rem))] overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) p-3 shadow-(--modal-shadow)"
          }
          data-job-finder-global-search-results
          ref={resultsRef}
        >
          <div className="flex flex-wrap items-center justify-between gap-1 px-2 pb-2 text-xs text-foreground-muted">
            <p
              aria-live="polite"
              className="min-h-[max(1lh,1rem+2px)]"
              role="status"
            >
              {status}
            </p>
            {resultCount > 0 && props.resultsLayout === "in-flow" ? (
              <span
                aria-hidden="true"
                className="inline-flex items-center gap-1"
              >
                {resultCount > 1 ? (
                  <>
                    <kbd>↑</kbd>
                    <kbd>↓</kbd>
                    <span className="mr-2">Move</span>
                  </>
                ) : null}
                <kbd>Enter</kbd> Open
              </span>
            ) : null}
          </div>
          {incomplete ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-(--radius-field) border border-(--warning-border) bg-(--warning-surface) px-3 py-2 text-sm text-foreground-soft"
              role="alert"
            >
              <span>
                {more.failed
                  ? "Your saved jobs could not be searched."
                  : more.entries.length > 0
                    ? "Some of your saved jobs could not be searched; these are the ones that could."
                    : "Some of your saved jobs could not be searched, and none of the rest match."}
              </span>
              <button
                className="rounded-(--radius-field) px-2 py-1 font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-ring"
                onClick={() => {
                  inputRef.current?.focus({ preventScroll: true });
                  dispatchSearch(query);
                }}
                type="button"
              >
                Try again
              </button>
            </div>
          ) : null}
          {groups.length === 0 && !searching && !incomplete ? (
            <div
              className="grid justify-items-center gap-1 px-3 py-6 text-center"
              data-job-finder-global-search-empty
            >
              <SearchX
                aria-hidden="true"
                className="mb-1 size-5 text-foreground-muted"
              />
              <p className="text-sm font-medium text-(--text-headline)">
                No results for &ldquo;{query.trim()}&rdquo;
              </p>
              <p className="max-w-sm text-(length:--text-small) text-foreground-soft">
                Try a company, a job title, or a screen such as Settings. Hidden
                jobs are searched too.
              </p>
            </div>
          ) : groups.length === 0 ? null : (
            <div
              aria-label="Search results"
              className="grid"
              id={listboxId}
              role="listbox"
            >
              {groups.map((group, groupIndex) => (
                <div
                  aria-label={kindLabels[group.kind]}
                  className="grid gap-1 py-1"
                  key={group.kind}
                  role="group"
                >
                  <p
                    className="flex items-center justify-between px-2 pt-1 text-xs font-semibold text-foreground-soft"
                    data-job-finder-global-search-group
                  >
                    {kindLabels[group.kind]}
                    <span className="font-normal tabular-nums text-foreground-muted">
                      {group.entries.length.toLocaleString()}
                    </span>
                  </p>
                  {group.entries.map((entry, entryIndex) => {
                    const optionIndex =
                      (groupOffsets[groupIndex] ?? 0) + entryIndex;
                    return (
                      <SearchOption
                        key={entryKey(entry)}
                        entry={entry}
                        active={optionIndex === highlighted}
                        id={`${inputId}-option-${optionIndex}`}
                        choose={choose}
                        highlight={setActiveKey}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}

const SearchOption = memo(function SearchOption({
  active,
  entry,
  id,
  choose,
  highlight,
}: {
  active: boolean;
  entry: JobFinderGlobalSearchEntry;
  id: string;
  choose: (entry: JobFinderGlobalSearchEntry) => void;
  highlight: (key: string) => void;
}) {
  return (
    <button
      aria-selected={active}
      className={`grid w-full min-w-0 rounded-(--radius-field) px-3 py-2 text-left focus-visible:outline-none focus-ring ${active ? "bg-accent-tint selected-bar" : ""}`}
      data-highlighted={active ? "true" : undefined}
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={() => {
        if (!active) highlight(entryKey(entry));
      }}
      id={id}
      onClick={() => choose(entry)}
      tabIndex={-1}
      role="option"
      type="button"
    >
      <strong
        className="min-w-0 break-words text-sm text-(--text-headline)"
        title={entry.title}
      >
        {entry.title}
      </strong>
      <span
        className="min-w-0 break-words text-xs text-foreground-muted"
        title={entry.subtitle}
      >
        {entry.subtitle}
      </span>
    </button>
  );
});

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
        className="workspace-search-panel absolute inset-x-4 top-16 mx-auto max-h-[calc(100dvh-5rem)] max-w-xl overflow-y-auto rounded-(--radius-panel) border border-(--surface-panel-border) bg-(--surface-panel-raised) p-3 shadow-(--modal-shadow)"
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
