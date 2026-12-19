import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import type { JobCommandOutput } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { createOpeningDraft, useDraftField } from "./opening-draft";
import { savedJobHref } from "../lib/job-finder-route-hrefs";

type Preview = JobCommandOutput<"preview_source_lead">;
type Check = Preview | "checking" | "failed";
type Board = { url: string; label: string };

// A preview belongs to this dialog. Leaving it ends the queue, including
// when the person switches to a listing in the browser.
export function useSourcePreviews(
  active: boolean,
  completed?: ReturnType<typeof createOpeningDraft>["completed"],
) {
  const [results, setResults] = useState(
    () => new Map<string, Check>(completed),
  );
  const [expanded, expand] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const generation = useRef(0);
  useEffect(() => {
    if (!active) {
      setWaiting(false);
      setResults(
        (previous) =>
          new Map([...previous].filter(([, result]) => result !== "checking")),
      );
    }
    return () => {
      generation.current++;
    };
  }, [active]);

  const check = async (sites: Board[]) => {
    if (waiting || !sites.length) return;
    const request = ++generation.current;
    setWaiting(true);
    setProgress({ done: 0, total: sites.length });
    for (const site of sites) {
      completed?.delete(site.url);
      setResults((prev) => new Map(prev).set(site.url, "checking"));
      const answer = await window.nestor.jobs
        .run("preview_source_lead", { url: site.url })
        .catch(() => "failed" as const);
      if (generation.current !== request) return;
      completed?.set(site.url, answer);
      setResults((prev) => new Map(prev).set(site.url, answer));
      setProgress((previous) => ({ ...previous, done: previous.done + 1 }));
    }
    setWaiting(false);
  };

  const stop = () => {
    generation.current++;
    setWaiting(false);
    setResults(
      (prev) =>
        new Map([...prev].filter(([, result]) => result !== "checking")),
    );
  };

  return { results, expanded, expand, check, waiting, progress, stop };
}

export function previewLabel(answer?: Check) {
  if (!answer) return "Preview";
  if (answer === "checking") return "Checking…";
  if (answer === "failed" || answer.count == null) return "Unverified";
  return (
    answer.count.toLocaleString() +
    (answer.count === 1 ? " opening" : " openings")
  );
}

export function postedDate(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

const PAGE = 5;

function scrollParent(node: HTMLElement | null) {
  for (let el = node?.parentElement; el; el = el.parentElement) {
    const { overflowY } = getComputedStyle(el);
    if (
      (overflowY === "auto" || overflowY === "scroll") &&
      el.scrollHeight > el.clientHeight
    )
      return el;
  }
  return null;
}

/**
 * Keeps paging through openings under the pointer. The list holds the
 * tallest page seen since the filter last changed (a page of multi-city
 * postings no longer shrinks the card on the next one), and the clicked
 * Previous/Next button is scrolled back to the viewport spot it was clicked
 * at, so repeated clicks land on the same button.
 */
export function useStableOpeningsPager(
  page: number,
  paginated: boolean,
  resetKey: string,
) {
  const listRef = useRef<HTMLUListElement>(null);
  const tallest = useRef({ key: resetKey, height: 0 });
  const anchor = useRef<{ button: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list) {
      if (!paginated || tallest.current.key !== resetKey) {
        tallest.current = { key: resetKey, height: 0 };
      }
      list.style.minHeight = "";
      if (paginated) {
        const height = Math.max(tallest.current.height, list.offsetHeight);
        tallest.current.height = height;
        list.style.minHeight = `${height}px`;
      }
    }
    const held = anchor.current;
    anchor.current = null;
    if (!held?.button.isConnected) return;
    const shift = held.button.getBoundingClientRect().top - held.top;
    const scroller = shift ? scrollParent(held.button) : null;
    if (scroller) scroller.scrollTop += shift;
  }, [page, paginated, resetKey]);
  return {
    listRef,
    /** Call from the Previous/Next click before changing the page. */
    hold(button: HTMLElement) {
      anchor.current = { button, top: button.getBoundingClientRect().top };
    },
  };
}

export function openingKey(board: string, url: string) {
  return JSON.stringify([board, url]);
}

export function useOpeningActions(
  perform: (action: string, operation: () => Promise<void>) => Promise<void>,
  setNotice: (message: string) => void,
  openRoute: (route: string) => void,
  draft?: ReturnType<typeof createOpeningDraft>,
) {
  const [state] = useState(() => draft ?? createOpeningDraft());
  const [saved, setSavedJobs] = useDraftField(state.saved);
  const [picks, setPicks] = useDraftField(state.picks);
  const [saving, setSaving] = useState<string | null>(null);
  const saveBoard = async (url: string, openingUrls: string[]) => {
    const result = await window.nestor.jobs.run("save_source_openings", {
      url,
      openingUrls,
    });
    setSavedJobs((prev) => {
      const next = new Map(prev);
      for (const job of result.saved)
        next.set(openingKey(url, job.url), job.id);
      return next;
    });
    // Saved IDs take precedence over picks. Keep the snapshot so View saved
    // stays available if a recheck no longer includes this listing.
    return result;
  };
  const viewJob = (id: number) =>
    void perform("open the saved job", async () => {
      const job = await window.nestor.jobs.run("get_job", { id });
      if (!job) {
        setNotice(
          "This job is no longer saved. Check the board again for current openings.",
        );
        setSavedJobs(
          (prev) => new Map([...prev].filter(([, value]) => value !== id)),
        );
        setPicks(
          (prev) => new Map([...prev].filter(([key]) => saved.get(key) !== id)),
        );
        return;
      }
      openRoute(savedJobHref(job.id, job.stage));
    });
  const saveJob = (board: string, url: string) =>
    void perform("save this opening", async () => {
      setSaving(url);
      try {
        const { saved, failed } = await saveBoard(board, [url]);
        const job = saved[0];
        if (!job) {
          setNotice(
            failed?.[0]?.reason ??
              "The board didn’t return this opening. Check again or open the listing to see what changed.",
          );
          return;
        }
        setNotice(
          job.added
            ? "Saved to Found. Your job sites are unchanged."
            : "Already saved. The job stayed in its current stage.",
        );
      } finally {
        setSaving(null);
      }
    });
  return { saved, saving, viewJob, saveJob, saveBoard, picks, setPicks };
}

type OpeningActions = ReturnType<typeof useOpeningActions>;

export function OpeningAction({
  opening,
  board,
  row,
  disabled,
  name = row.title,
}: {
  opening: OpeningActions;
  name?: string;
  board: string;
  row: { url: string | null; title: string; savedJobId?: number | null };
  disabled: boolean;
}) {
  const { saved, saving, viewJob, saveJob } = opening;
  const url = row.url;
  const id = (url && saved.get(openingKey(board, url))) || row.savedJobId;
  return id != null ? (
    <Button
      size="sm"
      variant="ghost"
      disabled={disabled}
      aria-label={`View saved job ${name}`}
      onClick={() => viewJob(id)}
    >
      View saved
    </Button>
  ) : url ? (
    <Button
      size="sm"
      variant="outline"
      pending={saving === url}
      disabled={disabled}
      aria-label={`Save job ${name}`}
      onClick={() => saveJob(board, url)}
    >
      Save job
    </Button>
  ) : null;
}

// Enabled reads as an outline button; disabled is a faint label with no
// fill or edge, so a disabled pager button never looks like a filled pill.
export const OPENINGS_PAGER_BUTTON_CLASS =
  "disabled:border-transparent disabled:bg-transparent disabled:text-foreground-muted disabled:opacity-60";

export function SourceOpenings({
  site,
  answer,
  refresh,
  visit,
  opening,
  disabled,
  checking,
}: {
  site: Board;
  answer: Check;
  refresh: () => void;
  visit: (url: string) => void;
  opening: OpeningActions;
  disabled: boolean;
  checking: boolean;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const preview = typeof answer === "object" ? answer : null;
  const rows = (preview?.openings ?? []).filter((row) => {
    const text = [row.title, row.location].join(" ").toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  const current = Math.min(
    page,
    Math.max(0, Math.ceil(rows.length / PAGE) - 1),
  );
  const first = current * PAGE;
  const end = Math.min(rows.length, first + PAGE);
  const pager = useStableOpeningsPager(
    current,
    rows.length > PAGE,
    `${preview?.checkedAt ?? ""}\u0000${query}`,
  );
  const checked = preview
    ? new Date(preview.checkedAt).toLocaleTimeString(undefined, {
        hour: "numeric",
        minute: "2-digit",
      })
    : null;
  return (
    <section
      aria-label={`Openings at ${site.label}`}
      data-source-openings
      className="mt-2 grid min-w-0 gap-2 border-l-2 border-(--surface-panel-border) pl-3 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-xs text-foreground-muted" role="status">
          {answer === "checking"
            ? "Checking public listings…"
            : answer === "failed"
              ? "Couldn’t reach the board. Try again or open the site."
              : answer.count == null
                ? "Couldn’t verify openings. Open the site to check."
                : answer.count === 0
                  ? "No openings reported by the board."
                  : `${previewLabel(answer)} in the ${answer.evidence === "feed" ? "public feed" : "page data"}`}
          {checked && ` · Checked at ${checked}`}
        </p>
        {answer !== "checking" && (
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled || checking}
            onClick={() => {
              setPage(0);
              refresh();
            }}
          >
            {answer === "failed" ? "Retry" : "Check again"}
          </Button>
        )}
      </div>
      {preview?.warning && (
        <p className="text-xs wrap-anywhere">{preview.warning}</p>
      )}
      {preview && preview.openings.length > 0 && (
        <>
          <Input
            type="search"
            aria-label={`Filter openings at ${site.label}`}
            placeholder="Filter openings by title or location"
            value={query}
            onChange={(event) => {
              setPage(0);
              setQuery(event.target.value);
            }}
          />
          {rows.length > PAGE && (
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 text-xs whitespace-nowrap text-foreground-muted tabular-nums">
                {first + 1}–{end} of {rows.length.toLocaleString()}
              </span>
              {/* Never split: Previous and Next stay put from page to page. */}
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className={OPENINGS_PAGER_BUTTON_CLASS}
                  disabled={!current}
                  onClick={(event) => {
                    pager.hold(event.currentTarget);
                    setPage(current - 1);
                  }}
                >
                  Previous openings
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className={OPENINGS_PAGER_BUTTON_CLASS}
                  disabled={end === rows.length}
                  onClick={(event) => {
                    pager.hold(event.currentTarget);
                    setPage(current + 1);
                  }}
                >
                  Next openings
                </Button>
              </div>
            </div>
          )}
          {rows.length === 0 ? (
            <p role="status">No openings match this filter.</p>
          ) : (
            <ul className="grid content-start gap-2">
              {rows.slice(first, end).map((row, index) => {
                const url = row.url;
                return (
                  <li className="flex items-center gap-2" key={first + index}>
                    <div className="grid min-w-0 flex-1 gap-0.5">
                      {url ? (
                        <button
                          type="button"
                          disabled={disabled}
                          className="inline-flex max-w-full min-w-0 items-start gap-1 text-left font-medium hover:underline"
                          title={row.title}
                          onClick={() => visit(url)}
                        >
                          <span className="line-clamp-2 wrap-break-word">
                            {row.title}
                          </span>
                          <ExternalLink
                            className="mt-1 size-3 shrink-0"
                            aria-hidden
                          />
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={disabled}
                          aria-label={`Open site for ${row.title}`}
                          className="inline-flex max-w-full min-w-0 items-start gap-1 text-left font-medium hover:underline"
                          title={row.title}
                          onClick={() => visit(site.url)}
                        >
                          <span className="line-clamp-2 wrap-break-word">
                            {row.title} · Open site
                          </span>
                          <ExternalLink
                            className="mt-1 size-3 shrink-0"
                            aria-hidden
                          />
                        </button>
                      )}
                      {(() => {
                        const meta = [
                          row.location,
                          postedDate(row.postedAt),
                          row.unverified && "Unverified link",
                          row.savedJobId != null && "Already saved",
                        ]
                          .filter(Boolean)
                          .join(" · ");
                        // Single-line meta keeps every page row the same height;
                        // the full multi-city list is on hover.
                        return (
                          <span
                            className="truncate text-xs text-foreground-muted"
                            title={meta}
                          >
                            {meta}
                          </span>
                        );
                      })()}
                    </div>
                    <OpeningAction
                      board={site.url}
                      opening={opening}
                      row={row}
                      disabled={disabled}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
