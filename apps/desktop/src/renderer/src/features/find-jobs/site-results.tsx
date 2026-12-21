import { siteDisplayName } from "./site-display-name";
import { ChevronDown } from "lucide-react";
import { Link } from "react-router-dom";
import { sourceReviewHref } from "@renderer/features/job-finder/lib/job-finder-route-hrefs";
import { AskAssistantButton } from "@renderer/features/job-finder/assistant/ask-assistant-button";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  JobSearchSourcePage,
  JobSearchSourceQuery,
  JobSearchSourceState,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";
import { Input } from "@renderer/components/ui/input";
import {
  Popover,
  type PopoverPlacement,
} from "@renderer/components/ui/popover";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";
import { cn } from "@renderer/lib/cn";
import { plural } from "@renderer/features/job-lists";
import { SiteIcon } from "@renderer/features/job-finder/components/site-icon";
import {
  describeFailure,
  TECHNICAL_DETAILS_LABEL,
} from "@renderer/features/job-finder/lib/describe-failure";

const EMPTY: JobSearchSourcePage = { rows: [], nextCursor: null, total: 0 };
const LABELS: Record<JobSearchSourceState["state"], string> = {
  waiting: "Waiting",
  searching: "Working",
  done: "Done",
  failed: "Could not read",
  needs_you: "Needs you",
  // The person pressed Stop.
  stopped: "Stopped",
  // Collection or individual posting reads left work for Keep reading.
  partial: "More to read",
};

function cleanKeepReadingError(reason: unknown): string {
  if (!(reason instanceof Error)) return "Could not keep reading. Try again.";
  return (
    reason.message.replace(
      /^Error invoking remote method '[^']+': (Error: )?/u,
      "",
    ) || "Could not keep reading. Try again."
  );
}

/**
 * Keep reading: a full read of one site, or of every site the last Quick
 * search stopped early. The search panel shows the run it starts.
 */
export function useKeepReading() {
  const [pendingTarget, setPendingTarget] = useState<number | "all" | null>(
      null,
    ),
    [error, setError] = useState<string | null>(null);
  const keepReading = useCallback((id?: number) => {
    setPendingTarget(id === undefined ? "all" : id);
    setError(null);
    void window.nestor.jobs
      .run("keep_reading", id === undefined ? {} : { id })
      .catch((reason: unknown) => setError(cleanKeepReadingError(reason)))
      .finally(() => setPendingTarget(null));
  }, []);
  const clearError = useCallback(() => setError(null), []);
  return {
    keepReading,
    clearError,
    pending: pendingTarget !== null,
    pendingTarget,
    error,
  };
}
function failureReason(message: string | null): string {
  if (/\btimed? out\b|\btimeout\b|\btook too long\b/iu.test(message ?? ""))
    return "This site took too long to respond.";
  if (/\bHTTP 404\b|\bpage not found\b/iu.test(message ?? ""))
    return "The page was not found.";
  if (/\bHTTP 410\b/iu.test(message ?? ""))
    return "This page is no longer available.";
  if (/\bHTTP [45]\d{2}\b/iu.test(message ?? ""))
    return "The site returned an error.";
  if (
    /ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ECONNREFUSED|ENOTFOUND/iu.test(
      message ?? "",
    )
  )
    return "This site could not be reached.";
  if (message?.includes("title or hiring employer could not be read"))
    return "The vacancy title or hiring employer could not be identified on this page.";
  return describeFailure(message, {
    unknownSentence: "This site could not be read completely.",
  }).sentence;
}

interface PostingReads {
  fullReads?: number | null | undefined;
  partialReads?: number | null | undefined;
  failedReads?: number;
}

function postingReads(source: PostingReads): string[] {
  return [
    ...(source.fullReads == null
      ? []
      : [`${plural(source.fullReads, "full posting")} read`]),
    ...(source.partialReads
      ? [`${plural(source.partialReads, "posting")} read in part`]
      : []),
    ...(source.failedReads
      ? [`${plural(source.failedReads, "page")} couldn’t be read`]
      : []),
  ];
}

/**
 * Explicit read-vs-kept summary for one searched site row so scanning many
 * listings with zero matching jobs clearly shows what was read vs kept.
 */
export function describeSiteSummaryCounts(
  source: PostingReads & {
    cards: number;
    added: number;
    seen?: number;
    merged?: number | null | undefined;
    related?: number;
    hidden?: number;
  },
): string {
  const merged = source.merged ?? 0;
  const related = source.related ?? 0;
  const showPostingReads =
    source.failedReads ||
    source.partialReads ||
    (source.fullReads != null && source.fullReads !== source.cards);
  return [
    ...(showPostingReads
      ? [`${plural(source.cards, "listing")} found`, ...postingReads(source)]
      : [`${plural(source.cards, "listing")} read`]),
    ...(source.added > 0 ? [`${plural(source.added, "new job")} kept`] : []),
    ...(merged > 0 ? [`${merged.toLocaleString()} matching updated`] : []),
    ...(source.added === 0 && merged === 0
      ? [
          related > 0
            ? plural(related, "related listing")
            : source.seen
              ? `${source.seen.toLocaleString()} seen before`
              : "0 matching kept",
        ]
      : []),
    ...(source.hidden
      ? [`${source.hidden.toLocaleString()} hidden for you`]
      : []),
  ].join(" · ");
}

/**
 * What a site's listings came to, in plain words: new ones that match your
 * search, ones that don't, ones found before, and pages it couldn't read.
 */
export function describeCounts(source: {
  related: number;
  unrelated: number;
  seen: number;
  failedReads: number;
  fullReads?: number | null | undefined;
  partialReads?: number | null | undefined;
}): string {
  return [
    `${source.related.toLocaleString()} ${source.related === 1 ? "match" : "matches"} for your search`,
    `${source.unrelated.toLocaleString()} not a match`,
    `${source.seen.toLocaleString()} found before`,
    ...postingReads(source),
  ].join(" · ");
}

/** Only an opened page is read. A search status never transports all 900 sites. */
export function SiteResults(props: {
  searchId: string;
  revision: number;
  /** Some sites failed: the report opens on them, and the button says so. */
  showFailures?: boolean;
  /** Trim horizontal button padding slightly when multiple recovery actions share the status row. */
  compact?: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  // Opens beside the search card, over the list, instead of pushing the
  // jobs down the page.
  const [placement, setPlacement] = useState<PopoverPlacement | null>(null);
  const open = placement !== null;
  const [text, setText] = useState("");
  const [outcome, setOutcome] = useState<JobSearchSourceQuery["outcome"]>(null);
  const [state, setState] = useState<JobSearchSourceState["state"] | null>(
    props.showFailures ? "failed" : null,
  );
  useEffect(() => {
    setState(props.showFailures ? "failed" : null);
    setOutcome(null);
    setText("");
  }, [props.searchId, props.showFailures]);
  useEffectWhileKeptRouteShown(() => () => setPlacement(null), []);
  useEffect(() => {
    if (!open) return undefined;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent) {
        if (event.key === "Escape") {
          setPlacement(null);
          trigger.current?.focus();
        }
        return;
      }
      const target = event.target as Node;
      if (
        !surface.current?.contains(target) &&
        !trigger.current?.contains(target)
      )
        setPlacement(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);
  const [cursors, setCursors] = useState([0]),
    [index, setIndex] = useState(0);
  const [page, setPage] = useState(EMPTY),
    [error, setError] = useState<string | null>(null);
  const more = useKeepReading();
  useEffect(() => {
    setCursors([0]);
    setIndex(0);
  }, [props.searchId, text, state, outcome]);
  const after = cursors[index] ?? 0;
  useEffect(() => {
    if (!open) return;
    let live = true;
    void window.nestor.jobs
      .run("list_search_sources", {
        searchId: props.searchId,
        text,
        state,
        outcome,
        after,
        limit: 25,
      })
      .then((next) => {
        if (live) {
          setPage(next);
          setError(null);
        }
      })
      .catch((reason: unknown) => {
        if (live)
          setError(
            describeFailure(reason, {
              unknownSentence: "Could not load site results.",
            }).userMessage,
          );
      });
    return () => {
      live = false;
    };
  }, [open, props.searchId, props.revision, text, state, outcome, after]);
  const summary = page.overview;
  return (
    <>
      <Button
        aria-expanded={open}
        aria-haspopup="dialog"
        className={cn("shrink-0 gap-1.5", props.compact && "px-2")}
        onClick={() => {
          if (open) {
            setPlacement(null);
            return;
          }
          const rect = trigger.current!.getBoundingClientRect();
          const width = Math.min(560, window.innerWidth - 16);
          setPlacement({
            top: rect.bottom + 6,
            left: Math.max(
              8,
              Math.min(rect.right - width, window.innerWidth - width - 8),
            ),
            width,
            maxHeight: Math.max(280, window.innerHeight - rect.bottom - 24),
          });
        }}
        ref={trigger}
        size="toolbar"
        type="button"
        variant="ghost"
      >
        {/* The status line beside it carries the one warning dot for failed
            sites (C3: one dot per bar, never a second on its button). */}
        What each site found
        <ChevronDown aria-hidden="true" />
      </Button>
      <Popover
        className="grid content-start gap-3 p-3 text-sm text-foreground-soft"
        label="What each site found"
        open={open}
        placement={placement ?? { top: 0, left: 0 }}
        ref={surface}
      >
        <div
          className="grid min-w-0 gap-3"
          aria-label="Per-site search results"
        >
          <AskAssistantButton
            className="w-fit max-w-full"
            label="Explain my search results"
            mention={{
              kind: "run",
              id: props.searchId,
              label: "This job search",
            }}
            onOpen={() => setPlacement(null)}
            prompt="Explain what limited this search and how I can find more good matches. Check which sites were fully read, what was new or already saved, and where the strong matches and applications came from over the last 30 days. Distinguish unclear eligibility from an actual conflict. Recommend concrete next steps without changing anything."
          />
          <div className="flex gap-2">
            <Input
              aria-label="Find a searched site"
              className="min-w-0 flex-1"
              placeholder="Find a site"
              size="toolbar"
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <select
              className="h-8 rounded-(--radius-button) border border-(--control-border) bg-transparent px-2 text-(length:--text-small)"
              aria-label="Site result filter"
              value={state ?? "all"}
              onChange={(event) =>
                setState(
                  event.target.value === "all"
                    ? null
                    : (event.target.value as JobSearchSourceState["state"]),
                )
              }
            >
              <option value="all">All sites</option>
              <option value="needs_you">Needs you</option>
              <option value="failed">Could not read</option>
              <option value="partial">More to read</option>
              <option value="stopped">Stopped</option>
              <option value="waiting">Waiting</option>
              <option value="done">Done</option>
              <option value="searching">Working</option>
            </select>
          </div>
          {summary && !error ? (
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
          ) : null}
          {error || more.error ? (
            <p role="alert">{error ?? more.error}</p>
          ) : null}
          {/* Divider rows, as Activity lists its work: one hairline
              between sites, no card per site. */}
          <ul className="grid min-w-0 list-none divide-y divide-(--surface-panel-border) p-0">
            {page.rows.map((source) => (
              <li
                key={source.sourceId}
                className="min-w-0 px-2 py-2"
                data-site-result
              >
                <Disclosure
                  className="w-full"
                  defaultOpen={
                    source.state === "failed" || source.state === "needs_you"
                  }
                  summary={
                    <>
                      <SiteIcon className="mt-0.5" url={source.url} />
                      <span className="min-w-0 whitespace-normal">
                        <strong className="text-foreground [overflow-wrap:anywhere]">
                          {siteDisplayName(source.label, source.url)}
                        </strong>{" "}
                        · {LABELS[source.state]} ·{" "}
                        {describeSiteSummaryCounts(source)}
                      </span>
                    </>
                  }
                  summaryClassName="h-auto min-h-8 w-full items-start py-1 text-left [&>svg:first-child]:mt-0.5"
                  contentClassName="px-2 pb-2 pt-1"
                >
                  <p className="break-all text-xs text-foreground-muted">
                    {source.url}
                  </p>
                  <p className="mt-1">{describeCounts(source)}</p>
                  <Link
                    className="mt-1 inline-block rounded-(--radius-small) font-medium text-(--link) hover:underline focus-ring"
                    to={sourceReviewHref([
                      {
                        id: source.sourceId,
                        label: siteDisplayName(source.label, source.url),
                      },
                    ])}
                    onClick={() => setPlacement(null)}
                  >
                    Review saved jobs in Found · All dates
                  </Link>
                  {source.state === "failed" ? (
                    <p className="mt-1">{failureReason(source.message)}</p>
                  ) : source.message ? (
                    <p className="mt-1 whitespace-pre-wrap">{source.message}</p>
                  ) : source.state === "waiting" ? (
                    <p className="mt-1">Queued to read this site.</p>
                  ) : source.state === "searching" ? (
                    <p className="mt-1">
                      This site's search is still in progress. No waiting reason
                      has been reported.
                    </p>
                  ) : null}
                  {["partial", "failed", "stopped"].includes(source.state) ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <span>
                        {source.state === "partial"
                          ? "This site's coverage is unfinished — unseen listings may remain."
                          : "Saved results are kept. Continue this site's unfinished work."}
                      </span>
                      {Number.isSafeInteger(Number(source.sourceId)) &&
                      Number(source.sourceId) > 0 ? (
                        <Button
                          size="toolbar"
                          variant="outline"
                          disabled={
                            more.pending &&
                            more.pendingTarget !== Number(source.sourceId)
                          }
                          pending={
                            more.pendingTarget === Number(source.sourceId)
                          }
                          onClick={() =>
                            more.keepReading(Number(source.sourceId))
                          }
                        >
                          {source.state === "partial"
                            ? "Keep reading"
                            : "Continue site"}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                  {source.state === "failed" && source.message ? (
                    <Disclosure
                      className="mt-2 text-xs text-foreground-muted"
                      summary={TECHNICAL_DETAILS_LABEL}
                    >
                      <p className="whitespace-pre-wrap break-words">
                        {source.message}
                      </p>
                    </Disclosure>
                  ) : null}
                </Disclosure>
              </li>
            ))}
          </ul>
          {!page.rows.length && !error ? (
            <p>No sites match this filter.</p>
          ) : null}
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
                setCursors((old) => [
                  ...old.slice(0, index + 1),
                  page.nextCursor!,
                ]);
                setIndex((value) => value + 1);
              }}
            >
              Next sites
            </Button>
          </nav>
        </div>
      </Popover>
    </>
  );
}
