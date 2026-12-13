import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Plus, Search } from "lucide-react";
import { useNavigate } from "react-router-dom";
import type { JobCommandOutput } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { Dialog } from "@renderer/components/ui/dialog";
import { Input } from "@renderer/components/ui/input";
import { AskAssistantButton } from "../assistant/ask-assistant-button";
import { searchSelectedSites } from "../assistant/search-selected-sites";
import { describeFailure } from "../lib/describe-failure";
import { useJobFinderOverlayOwnership } from "../lib/job-finder-overlay-ownership";
import { CheckedOpenings } from "./checked-openings";
import {
  previewLabel,
  SourceOpenings,
  useOpeningActions,
  useSourcePreviews,
} from "./source-openings";

type Page = JobCommandOutput<"list_source_leads">;
type Lead = Page["rows"][number];
type Receipt = JobCommandOutput<"add_recommended_sites">;

function siteCount(n: number) {
  return n === 1 ? "1 site" : `${n.toLocaleString()} sites`;
}

function research(selected: Lead[]) {
  return [
    selected.length
      ? "Check only these selected employer boards for current openings that match my target roles and where I can work. Use these exact board links, even if other employers have similar names. " +
        selected.map((lead) => lead.url).join(" ")
      : "Find more job sites for my target roles and the places I can work. Look for direct employers and relevant local or specialist boards beyond my saved sites.",
    "Compare them with my profile and existing sites. Show options I can select, with links to current jobs, locations and anything uncertain. Leave my sites unchanged.",
  ].join(" ");
}

export function SourceLeadsButton() {
  const [state, setState] = useState<"closed" | "open" | "inspecting">(
    "closed",
  );
  const close = useCallback(() => setState("closed"), []);
  return (
    <>
      <Button
        size="sm"
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        onClick={() => setState("open")}
      >
        <Plus aria-hidden />
        Find more sites
      </Button>
      {state !== "closed" && (
        <SourceLeadsDialog
          active={state === "open"}
          close={close}
          inspect={() => setState("inspecting")}
        />
      )}
    </>
  );
}

function SourceLeadsDialog({
  close,
  active,
  inspect,
}: {
  close: () => void;
  active: boolean;
  inspect: () => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [pages, setPages] = useState<(string | null)[]>([null]);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<Page | null>(null);
  const [picked, setPicked] = useState(new Map<string, Lead>());
  const [onlyPicked, setOnlyPicked] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const dismiss = useCallback(() => {
    if (!pending.current) close();
  }, [close]);
  useJobFinderOverlayOwnership({ active, close: dismiss, modal: true });
  const previews = useSourcePreviews(active && !receipt);
  const selected = [...picked.values()];
  const text = query.trim();
  const cursor = pages.at(-1) ?? null;
  useEffect(() => {
    if (!active || receipt || onlyPicked) return;
    let live = true;
    setPage(null);
    setError(null);
    const load = () => {
      void window.nestor.jobs
        .run("list_source_leads", { text, cursor, limit: 6 })
        .then((result) => {
          if (live) setPage(result);
        })
        .catch(() => {
          if (live) setError("Couldn’t load sites from your saved jobs.");
        });
    };
    const timer = text && !cursor ? setTimeout(load, 180) : undefined;
    if (timer === undefined) load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, text, cursor, revision, receipt, onlyPicked]);

  const perform = async (action: string, fn: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (cause) {
      setError(describeFailure(cause, { action }).userMessage);
    } finally {
      setBusy(false);
      pending.current = false;
    }
  };
  const browse = () => {
    setPages([null]);
    setPicked(new Map());
    setOnlyPicked(false);
    setError(null);
    setPage(null);
    setReceipt(null);
    setRevision((r) => r + 1);
  };
  const add = () =>
    perform("add job sites", async () => {
      if (!selected.length) return;
      const result = await window.nestor.jobs.run("add_recommended_sites", {
        fromSavedJobs: true,
        sources: selected.map(({ url, label }) => ({ url, label })),
      });
      setReceipt(result);
    });
  const undo = (undoId: number) =>
    perform("undo site changes", async () => {
      const result = await window.nestor.jobs.run("undo_site_change", {
        undoId,
      });
      browse();
      setNotice(
        result.skipped
          ? `Removed ${siteCount(result.changed)}. Kept ${siteCount(result.skipped)} that changed since you added them.`
          : "Addition undone. Your saved jobs are unchanged.",
      );
    });
  const search = (batch: Receipt) =>
    perform("search these sites", async () => {
      const message = await searchSelectedSites(batch.added, {
        onReadSites: async () => {
          const matches = await window.nestor.jobs.run(
            "match_recommended_sites",
            { urls: batch.added.map((item) => item.url) },
          );
          return new Map(
            matches.flatMap(({ saved }) =>
              saved ? [[saved.id, saved.enabled] as const] : [],
            ),
          );
        },
        onOpenRoute: (route) => {
          close();
          void navigate(route);
        },
      });
      if (message) setNotice(message);
    });
  const rows = onlyPicked ? selected : page?.rows;
  const unchecked =
    rows?.filter((site) => !previews.results.has(site.url)) ?? [];
  const checked = selected.filter((site) => {
    const result = previews.results.get(site.url);
    return result !== undefined && result !== "checking";
  });
  const choosePastMatches = () =>
    perform("select sites with past matches", async () => {
      const next = new Map(picked);
      let after: string | null = null;
      do {
        const batch: Page = await window.nestor.jobs.run("list_source_leads", {
          text,
          cursor: after,
          limit: 100,
        });
        for (const site of batch.rows) {
          if (site.goodFits > 0) next.set(site.url, site);
        }
        // The list is ordered by the number of past good fits.
        after = batch.rows.at(-1)?.goodFits ? batch.nextCursor : null;
      } while (after);
      if (!next.size) {
        setNotice(
          "No sites in these results have a saved score of 65 or higher.",
        );
        return;
      }
      setPicked(next);
      setOnlyPicked(true);
    });
  const visit = (url: string) =>
    void perform("open this site", async () => {
      await window.nestor.browser.command({ type: "open", url });
      inspect();
    });
  const opening = useOpeningActions(perform, setNotice, (route) => {
    close();
    void navigate(route);
  });
  const toggle = (site: Lead, checked: boolean) => {
    const next = new Map(picked);
    if (checked) next.set(site.url, site);
    else next.delete(site.url);
    if (!next.size) setOnlyPicked(false);
    setPicked(next);
  };

  return (
    <Dialog
      open={active}
      title={
        comparing
          ? "Compare openings"
          : receipt
            ? receipt.added.length
              ? `Added ${siteCount(receipt.added.length)}`
              : "No new sites added"
            : "Find more job sites"
      }
      description={
        comparing
          ? "Save individual jobs to Found for AI scoring. The sites won’t be added to future searches."
          : receipt
            ? receipt.added.length
              ? "These sites are on for future searches. You can search just these sites now."
              : "Your saved sites are unchanged."
            : "Check public openings from sites linked to saved jobs. Previews use no AI. Save individual roles for scoring or add sites to future searches."
      }
      onClose={dismiss}
      size="lg"
      footer={
        comparing ? (
          <Button
            disabled={busy}
            variant="outline"
            size="sm"
            onClick={() => setComparing(false)}
          >
            Back to selected sites
          </Button>
        ) : receipt ? (
          <>
            {receipt.undoId != null && (
              <Button
                disabled={busy}
                variant="ghost"
                size="sm"
                onClick={() => void undo(receipt.undoId!)}
              >
                Undo
              </Button>
            )}
            <Button
              disabled={busy}
              variant="outline"
              size="sm"
              onClick={browse}
            >
              Browse more
            </Button>
            {receipt.added.length > 0 && (
              <Button
                disabled={busy}
                size="sm"
                onClick={() => void search(receipt)}
              >
                <Search aria-hidden />
                Search {siteCount(receipt.added.length)} now
              </Button>
            )}
          </>
        ) : (
          <>
            {selected.length > 0 && (
              <Button
                disabled={busy}
                className="mr-auto"
                size="sm"
                variant="ghost"
                onClick={() => setOnlyPicked(!onlyPicked)}
              >
                {onlyPicked
                  ? "Back to sites"
                  : `Review selected (${selected.length})`}
              </Button>
            )}
            {!busy && (
              <AskAssistantButton
                label={
                  selected.length
                    ? "Check with Assistant"
                    : "Find sites with Assistant"
                }
                prompt={research(selected)}
                onOpen={close}
              />
            )}
            <Button
              disabled={!selected.length || busy}
              size="sm"
              onClick={() => void add()}
            >
              {selected.length
                ? `Add ${siteCount(selected.length)}`
                : "Add selected sites"}
            </Button>
          </>
        )
      }
    >
      <div className="grid gap-3 text-sm" data-source-leads>
        {error && (
          <div role="alert" className="flex items-center gap-2">
            {error}
            {!page && !receipt && !onlyPicked && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setRevision((r) => r + 1)}
              >
                Retry
              </Button>
            )}
          </div>
        )}
        {notice && <p role="status">{notice}</p>}
        {comparing ? (
          <CheckedOpenings
            sites={selected}
            results={previews.results}
            opening={opening}
            busy={busy}
            visit={visit}
            perform={perform}
            setNotice={setNotice}
          />
        ) : receipt ? (
          <>
            {receipt.added.length > 0 && (
              <p className="wrap-anywhere">
                {receipt.added.map(({ label }) => label).join(" · ")}
              </p>
            )}
            {receipt.skippedDuplicates.length > 0 && (
              <p>
                Already saved ·{" "}
                {receipt.skippedDuplicates.map(({ label }) => label).join(", ")}
              </p>
            )}
            {receipt.invalid.length > 0 && (
              <p className="wrap-anywhere">
                Couldn’t add {receipt.invalid.join(", ")}
              </p>
            )}
          </>
        ) : (
          <>
            {!onlyPicked && (
              <Input
                type="search"
                value={query}
                aria-label="Filter employer boards"
                maxLength={300}
                placeholder="Filter by employer, role, location or website"
                disabled={busy}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setPages([null]);
                }}
              />
            )}
            {rows && rows.length > 0 ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {onlyPicked ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || previews.waiting}
                      onClick={() => {
                        setPicked(new Map());
                        setOnlyPicked(false);
                      }}
                    >
                      Clear selection
                    </Button>
                  ) : rows.some((site) => site.goodFits > 0) || cursor ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || previews.waiting}
                      onClick={() => void choosePastMatches()}
                    >
                      Select sites with past 65+ scores
                    </Button>
                  ) : (
                    <span className="text-xs text-foreground-muted">
                      Past jobs and scores
                    </span>
                  )}
                  {onlyPicked && checked.length > 0 && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setComparing(true)}
                    >
                      Compare openings
                    </Button>
                  )}
                  {previews.waiting ? (
                    <div className="flex items-center gap-2">
                      <span
                        className="text-xs text-foreground-muted"
                        role="status"
                      >
                        Checked {previews.progress.done} of{" "}
                        {previews.progress.total}
                      </span>
                      <Button size="sm" variant="ghost" onClick={previews.stop}>
                        Stop checking
                      </Button>
                    </div>
                  ) : (
                    unchecked.length > 0 && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void previews.check(unchecked)}
                      >
                        {onlyPicked
                          ? `Check selected sites (${unchecked.length})`
                          : `Check this page (${unchecked.length})`}
                      </Button>
                    )
                  )}
                </div>
                <ul className="divide-y divide-(--surface-panel-border)">
                  {rows.map((site) => (
                    <li key={site.url} className="py-2">
                      <div className="flex items-center gap-2">
                        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
                          <Checkbox
                            aria-label={`Select ${site.label}`}
                            checked={picked.has(site.url)}
                            disabled={busy}
                            onCheckedChange={(value) =>
                              toggle(site, value === true)
                            }
                          />
                          <span className="grid min-w-0 gap-1 wrap-anywhere">
                            <span className="flex flex-wrap items-baseline gap-x-2">
                              <span className="font-semibold">
                                {site.label}
                              </span>
                              <span className="text-xs text-foreground-muted">
                                {site.url.replace(/^https?:\/\//, "")}
                              </span>
                            </span>
                            <span className="text-xs text-foreground-soft">
                              {[site.example.title, site.example.location]
                                .filter(Boolean)
                                .join(" · ")}
                            </span>
                          </span>
                        </label>
                        <span className="shrink-0 text-right text-xs leading-5 text-foreground-muted">
                          {site.jobs.toLocaleString()} saved
                          <span className="block">
                            {site.goodFits.toLocaleString()} at 65+
                          </span>
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          aria-expanded={previews.expanded === site.url}
                          aria-label={`${previews.expanded === site.url ? "Hide" : "Preview"} openings at ${site.label}`}
                          aria-description={
                            previews.results.has(site.url)
                              ? previewLabel(previews.results.get(site.url))
                              : undefined
                          }
                          disabled={
                            busy ||
                            (previews.waiting &&
                              !previews.results.has(site.url))
                          }
                          onClick={() => {
                            const expanded = previews.expanded === site.url;
                            previews.expand(expanded ? null : site.url);
                            if (!expanded && !previews.results.has(site.url))
                              void previews.check([site]);
                          }}
                        >
                          {previews.expanded === site.url
                            ? "Hide"
                            : previewLabel(previews.results.get(site.url))}
                        </Button>
                        <Button
                          variant="ghost"
                          size="toolbar"
                          aria-label={`Open ${site.label}`}
                          title={site.url}
                          disabled={busy}
                          onClick={() => visit(site.url)}
                        >
                          <ExternalLink aria-hidden />
                        </Button>
                      </div>
                      {previews.expanded === site.url &&
                        previews.results.has(site.url) && (
                          <SourceOpenings
                            site={site}
                            answer={previews.results.get(site.url)!}
                            refresh={() => void previews.check([site])}
                            checking={previews.waiting}
                            disabled={busy}
                            visit={visit}
                            opening={opening}
                          />
                        )}
                    </li>
                  ))}
                </ul>
              </>
            ) : rows ? (
              <p role="status">
                {text
                  ? "No matching boards. Try another employer or role."
                  : "No new boards in past jobs yet. Ask the Assistant to research sites for your goals."}
              </p>
            ) : (
              !error && <p role="status">Looking through saved jobs…</p>
            )}
            {!onlyPicked && page && page.total > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-auto text-xs text-foreground-muted">
                  {siteCount(page.total)} · Page {pages.length}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || !cursor}
                  onClick={() => setPages(pages.slice(0, -1))}
                >
                  Previous
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !page.nextCursor}
                  onClick={() => setPages([...pages, page.nextCursor])}
                >
                  Next
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
