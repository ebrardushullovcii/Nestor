import { memo, useMemo } from "react";
import { SearchX } from "lucide-react";
import {
  type JobFinderGlobalSearchEntry,
  type JobFinderGlobalSearchKind,
} from "./search-entries";
import { entryKey, type JobFinderGlobalSearchGroup } from "./search-entries";
import type { RefObject } from "react";
import type { JobFinderGlobalSearchFound } from "./use-saved-job-search";
const kindLabels: Record<JobFinderGlobalSearchKind, string> = {
  application: "Applications",
  job: "Jobs",
  screen: "Go to",
};

export function SearchResults({
  resultsLayout,
  resultsRef,
  inputId,
  listboxId,
  query,
  results,
  options,
  onRetry,
}: {
  resultsLayout: "overlay" | "in-flow" | undefined;
  resultsRef: RefObject<HTMLDivElement | null>;
  inputId: string;
  listboxId: string;
  query: string;
  results: {
    status: string | null;
    resultCount: number;
    groups: readonly JobFinderGlobalSearchGroup[];
    searching: boolean;
    more: JobFinderGlobalSearchFound | null;
  };
  options: {
    highlighted: number;
    choose: (entry: JobFinderGlobalSearchEntry) => void;
    setActiveKey: (key: string) => void;
  };
  onRetry: () => void;
}) {
  const { status, resultCount, groups, searching, more } = results;
  const { highlighted, choose, setActiveKey } = options;
  const groupOffsets = useMemo(() => {
    let offset = 0;
    return groups.map((group) => {
      const start = offset;
      offset += group.entries.length;
      return start;
    });
  }, [groups]);
  const incomplete = more?.incomplete;
  return (
    <div
      className={
        resultsLayout === "in-flow"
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
        {resultCount > 0 && resultsLayout === "in-flow" ? (
          <span aria-hidden="true" className="inline-flex items-center gap-1">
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
      {incomplete ? <SearchWarning found={more} onRetry={onRetry} /> : null}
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

function SearchWarning({
  found,
  onRetry,
}: {
  found: JobFinderGlobalSearchFound;
  onRetry: () => void;
}) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-(--radius-field) border border-(--warning-border) bg-(--warning-surface) px-3 py-2 text-sm text-foreground-soft"
      role="alert"
    >
      <span>
        {found.failed
          ? "Your saved jobs could not be searched."
          : found.entries.length > 0
            ? "Some of your saved jobs could not be searched; these are the ones that could."
            : "Some of your saved jobs could not be searched, and none of the rest match."}
      </span>
      <button
        className="rounded-(--radius-field) px-2 py-1 font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-ring"
        onClick={onRetry}
        type="button"
      >
        Try again
      </button>
    </div>
  );
}
