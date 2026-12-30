import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import type { JobCommandOutput } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import type { createOpeningDraft } from "./opening-draft";

type Preview = JobCommandOutput<"preview_source_lead">;
type Check = Preview | "checking" | "failed";
type Board = { url: string; label: string };

import { OpeningAction, type useOpeningActions } from "./opening-actions";
export {
  OpeningAction,
  useOpeningActions,
  openingKey,
} from "./opening-actions";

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

// Keep Button's standard muted disabled surface (`--disabled-surface-button`)
// identically to Job sites pagination so disabled Next/Previous never look like
// floating bare text beside their enabled sibling (K2).
export const OPENINGS_PAGER_BUTTON_CLASS = "";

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
  opening: ReturnType<typeof useOpeningActions>;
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
          {describePreview(answer)}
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
              {rows.slice(first, end).map((row, index) => (
                <SourceOpeningRow
                  key={first + index}
                  row={row}
                  site={site}
                  disabled={disabled}
                  visit={visit}
                  opening={opening}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function SourceOpeningRow({
  row,
  site,
  disabled,
  visit,
  opening,
}: {
  row: Preview["openings"][number];
  site: Board;
  disabled: boolean;
  visit: (url: string) => void;
  opening: ReturnType<typeof useOpeningActions>;
}) {
  const { url } = row;
  const meta = [
    row.location,
    postedDate(row.postedAt),
    row.unverified && "Unverified link",
    row.savedJobId != null && "Already saved",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="flex items-center gap-2">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <button
          type="button"
          disabled={disabled}
          aria-label={url ? undefined : `Open site for ${row.title}`}
          className="inline-flex max-w-full min-w-0 items-start gap-1 text-left font-medium hover:underline"
          title={row.title}
          onClick={() => visit(url || site.url)}
        >
          <span className="line-clamp-2 wrap-break-word">
            {url ? row.title : `${row.title} · Open site`}
          </span>
          <ExternalLink className="mt-1 size-3 shrink-0" aria-hidden />
        </button>
        {/* Single-line meta keeps every page row the same height; the full
            multi-city list is on hover. */}
        <span className="truncate text-xs text-foreground-muted" title={meta}>
          {meta}
        </span>
      </div>
      <OpeningAction
        board={site.url}
        opening={opening}
        row={row}
        disabled={disabled}
      />
    </li>
  );
}

function describePreview(answer: Check) {
  return answer === "checking"
    ? "Checking public listings…"
    : answer === "failed"
      ? "Couldn’t reach the board. Try again or open the site."
      : answer.count == null
        ? "Couldn’t verify openings. Open the site to check."
        : answer.count === 0
          ? "No openings reported by the board."
          : `${previewLabel(answer)} in the ${answer.evidence === "feed" ? "public feed" : "page data"}`;
}
