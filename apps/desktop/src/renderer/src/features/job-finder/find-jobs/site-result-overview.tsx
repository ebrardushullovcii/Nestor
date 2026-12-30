import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import { plural } from "../lists";
import type {
  useSiteResultFilters,
  useSiteResultPages,
} from "./use-site-results";

export function renderSiteResultOverview(input: {
  filters: ReturnType<typeof useSiteResultFilters>;
  results: ReturnType<typeof useSiteResultPages>;
}) {
  const { outcome, setOutcome } = input.filters;
  const { error, summary } = input.results;
  return summary && !error ? (
    <div className="grid gap-2 text-xs" data-source-overview>
      <p aria-live="polite">
        <strong className="text-foreground">
          {plural(summary.newJobs, "new job")} from{" "}
          {summary.addingSites.toLocaleString()} of{" "}
          {plural(summary.sites, "site")}.
        </strong>{" "}
        {summary.seenWithoutAdditions > 0
          ? `${plural(summary.seenWithoutAdditions, "site")} had listings you’d seen before and no new jobs.`
          : null}
        {summary.unfinishedSites > 0
          ? `${summary.seenWithoutAdditions > 0 ? " " : ""}${plural(summary.unfinishedSites, "site")} unfinished — unseen listings may remain.`
          : null}
      </p>
      <div
        role="group"
        aria-label="Site outcomes"
        className="flex flex-wrap gap-1"
      >
        {(
          [
            [null, "All", summary.sites],
            ["added", "Added jobs", summary.addingSites],
            [
              "no_additions",
              "No additions",
              summary.sites - summary.addingSites,
            ],
            ["unfinished", "Unfinished", summary.unfinishedSites],
          ] as const
        ).map(([value, label, count]) => (
          <Button
            key={label}
            type="button"
            size="xs"
            variant={value === outcome ? "primary" : "outline"}
            aria-pressed={value === outcome}
            onClick={() => setOutcome(value)}
          >
            {label} {count.toLocaleString()}
          </Button>
        ))}
      </div>
    </div>
  ) : null;
}
export function renderSiteResultPagination(input: {
  results: ReturnType<typeof useSiteResultPages>;
}) {
  const { setCursors, index, setIndex, page } = input.results;
  return (
    <>
      {/* Paging only when there is more than one page. */}
      <nav
        aria-label="Site result pages"
        className={cn(
          "flex items-center justify-between gap-3",
          index === 0 && page.nextCursor === null && "hidden",
        )}
      >
        <Button
          size="toolbar"
          variant="ghost"
          disabled={index === 0}
          onClick={() => setIndex((value) => value - 1)}
        >
          Previous sites
        </Button>
        <span className="tabular-nums">
          {page.total
            ? `${index * 25 + 1}–${index * 25 + page.rows.length} of ${page.total.toLocaleString()}`
            : "0 sites"}
        </span>
        <Button
          size="toolbar"
          variant="ghost"
          disabled={page.nextCursor === null}
          onClick={() => {
            if (page.nextCursor === null) return;
            setCursors((old) => [...old.slice(0, index + 1), page.nextCursor!]);
            setIndex((value) => value + 1);
          }}
        >
          Next sites
        </Button>
      </nav>
    </>
  );
}
