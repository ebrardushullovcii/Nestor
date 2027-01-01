import { Input } from "@renderer/components/ui/input";
import {
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  JOB_FINDER_GLOBAL_SEARCH_LABEL,
  searchJobFinderEntries,
  type JobFinderGlobalSearchEntry,
} from "./search-entries";
import { isImeComposingEvent } from "../shared/navigation/job-finder-shortcuts";
import { SearchLauncher, useRecentSearchEntries } from "./search-launcher";
import { SearchResults } from "./search-results";
import {
  useSavedJobSearch,
  type JobFinderGlobalSearchMore,
} from "./use-saved-job-search";
import { useSearchActivation } from "./use-search-activation";
import { useSearchOptions } from "./use-search-options";
import { useSearchStatus } from "./use-search-status";

function useGroupedResults({
  entries,
  foundEntries,
  query,
  isQueryLongEnough,
  fresh,
}: {
  entries: readonly JobFinderGlobalSearchEntry[];
  foundEntries: readonly JobFinderGlobalSearchEntry[];
  query: string;
  isQueryLongEnough: boolean;
  fresh: { limited?: boolean } | null;
}) {
  const groups = useMemo(
    () =>
      isQueryLongEnough
        ? searchJobFinderEntries(entries, query, {
            found: foundEntries,
          })
        : [],
    [query, isQueryLongEnough, foundEntries, entries],
  );
  const visibleEntries = useMemo(
    () => groups.flatMap((group) => [...group.entries]),
    [groups],
  );
  const resultCount = visibleEntries.length;
  // The list shows at most 40 rows, and the store at most a few per stage:
  // the count says so instead of passing a cut list off as every match.
  const limited = useMemo(() => {
    if (!isQueryLongEnough) return false;
    if (fresh?.limited) return true;
    // Only a full list can have clipped local commands. In particular,
    // avoid filtering the same commands twice on each pending store read.
    if (resultCount < 40) return false;
    const local = searchJobFinderEntries(entries, query, {
      limit: 200,
    }).reduce((sum, group) => sum + group.entries.length, 0);
    return local + foundEntries.length > resultCount;
  }, [
    foundEntries.length,
    fresh,
    isQueryLongEnough,
    entries,
    query,
    resultCount,
  ]);
  return { groups, visibleEntries, resultCount, limited };
}

type SearchFieldProps = {
  entries: readonly JobFinderGlobalSearchEntry[];
  onNavigate: (entry: JobFinderGlobalSearchEntry) => void;
  searchMore?: JobFinderGlobalSearchMore;
  resultsLayout?: "overlay" | "in-flow";
};

function useSearchField(props: SearchFieldProps) {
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
  const { dispatchSearch, searching, carriedKeys, foundEntries, more, fresh } =
    useSavedJobSearch({
      query,
      isQueryLongEnough,
      isPopupDismissed,
      searchMore: props.searchMore,
    });
  const { groups, visibleEntries, resultCount, limited } = useGroupedResults({
    entries: props.entries,
    foundEntries,
    query,
    isQueryLongEnough,
    fresh,
  });
  const isPopupOpen = !isPopupDismissed && isQueryLongEnough;
  const selection = useSearchOptions({
    activeKey,
    setActiveKey,
    entries: visibleEntries,
    inputId,
    isPopupOpen,
    searching,
    resultsRef,
  });
  const { highlighted, activeOptionId } = selection;
  const status = useSearchStatus({
    searching,
    isQueryLongEnough,
    incomplete: more?.incomplete,
    limited,
    resultCount,
  });
  const { choose, activateEntry, clearActivation } = useSearchActivation({
    searching,
    carriedKeys,
    visibleEntries,
    onSelect: selectEntry,
  });
  const { recent, recordRecent } = useRecentSearchEntries(props.entries);
  function selectEntry(entry: JobFinderGlobalSearchEntry) {
    recordRecent(entry);
    props.onNavigate(entry);
    setQuery("");
    setActiveKey(null);
    setIsPopupDismissed(false);
  }

  function handleQueryChange(nextQuery: string) {
    clearActivation();
    if (resultsRef.current) resultsRef.current.scrollTop = 0;
    const clipped = nextQuery.slice(0, 200);
    setQuery(clipped);
    setActiveKey(null);
    setIsPopupDismissed(false);
    dispatchSearch(clipped);
  }

  function dismissPopup() {
    clearActivation();
    setIsPopupDismissed(true);
    setActiveKey(null);
  }

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    handleSearchKey(event, {
      isPopupOpen,
      resultsLayout: props.resultsLayout,
      resultCount,
      selection,
      dismissPopup,
      activateEntry,
    });
  }
  return {
    ids: { inputId, listboxId, scopeHelpId, keysHelpId, activeOptionId },
    input: {
      inputRef,
      query,
      isQueryLongEnough,
      isPopupOpen,
      handleQueryChange,
      handleInputKeyDown,
    },
    results: { status, resultCount, groups, searching, more },
    options: { highlighted, choose, setActiveKey },
    resultsRef,
    recent,
    selectEntry,
    navigate: (entry: JobFinderGlobalSearchEntry) => {
      props.onNavigate(entry);
      setQuery("");
      setActiveKey(null);
    },
    retry: () => {
      inputRef.current?.focus({ preventScroll: true });
      dispatchSearch(query);
    },
  };
}

export function JobFinderGlobalSearch(props: SearchFieldProps) {
  const field = useSearchField(props);
  const { inputId, listboxId, scopeHelpId, keysHelpId, activeOptionId } =
    field.ids;
  const {
    inputRef,
    query,
    isQueryLongEnough,
    isPopupOpen,
    handleQueryChange,
    handleInputKeyDown,
  } = field.input;
  const { resultCount, searching } = field.results;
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
      query.trim() === "" ? (
        <SearchLauncher
          recent={field.recent}
          selectEntry={field.selectEntry}
          onNavigate={field.navigate}
        />
      ) : null}
      {isPopupOpen ? (
        <SearchResults
          resultsLayout={props.resultsLayout}
          resultsRef={field.resultsRef}
          inputId={inputId}
          listboxId={listboxId}
          query={query}
          results={field.results}
          options={field.options}
          onRetry={field.retry}
        />
      ) : null}
    </section>
  );
}

function handleSearchKey(
  event: ReactKeyboardEvent<HTMLInputElement>,
  {
    isPopupOpen,
    resultsLayout,
    resultCount,
    selection,
    dismissPopup,
    activateEntry,
  }: {
    isPopupOpen: boolean;
    resultsLayout: "overlay" | "in-flow" | undefined;
    resultCount: number;
    selection: ReturnType<typeof useSearchOptions>;
    dismissPopup: () => void;
    activateEntry: (entry: JobFinderGlobalSearchEntry) => void;
  },
) {
  const { highlighted, moveActiveOption, selected } = selection;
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
    if (resultsLayout === "in-flow") return;
    event.preventDefault();
    dismissPopup();
    return;
  }
  if (resultCount === 0) {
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
    moveActiveOption(resultCount - 1);
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    if (selected) {
      activateEntry(selected);
    }
  }
}
