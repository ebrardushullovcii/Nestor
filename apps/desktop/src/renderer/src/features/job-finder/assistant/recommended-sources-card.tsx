import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ExternalLink, Search } from "lucide-react";
import {
  jobSiteLabel,
  siteComparisonKey,
  type AssistantMessagePart,
  type JobCommandOutput,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Checkbox } from "@renderer/components/ui/checkbox";
import { CheckedOpenings } from "../job-sites/checked-openings";
import {
  createOpeningDraft,
  draftField,
  useDraftField,
} from "../job-sites/opening-draft";
import { openUrlInJobFinderBrowser } from "../shared/open-outside-links";
import {
  OpeningAction,
  openingKey,
  useOpeningActions,
  useSourcePreviews,
} from "../job-sites/source-openings";
import { describeFailure } from "../shared/describe-failure";
import type { AssistantPartActions } from "./assistant-message-parts";
import { useAssistant } from "../shared/assistant-provider";
import {
  ReviewStorageWarning,
  restoredReview,
  watchReview,
  type ReviewAddress,
} from "./card-review";
import { searchSelectedSites } from "../shared/search-selected-sites";

type Card = Extract<AssistantMessagePart, { type: "recommended_sources" }>;
type Match = JobCommandOutput<"match_recommended_sites">[number];
type Added = JobCommandOutput<"add_recommended_sites">;
type Batch = Pick<Added, "added" | "undoId">;

type Board = { url: string; label: string };

const postingDate = new Intl.DateTimeFormat("en", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
});

/** Keep the calendar date printed by the employer across time zones. */
function formatExampleDate(posted: string): string {
  const date = /^(\d{4}-\d{2}-\d{2})(?:T|$)/u.exec(posted.trim())?.[1];
  if (!date) return posted;
  const parsed = new Date(date);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(date)
    ? postingDate.format(parsed)
    : posted;
}

const EXAMPLE_STALE_MS = 30 * 86_400_000;

/** Flags observed example dates that fall outside the default 30-day search window. */
export function isObservedExampleStale(
  posted: string | undefined,
  nowMs = Date.now(),
): boolean {
  const text = posted?.trim();
  if (!text) return false;
  const direct = Date.parse(text);
  if (Number.isFinite(direct)) return nowMs - direct > EXAMPLE_STALE_MS;
  const match = text
    .toLowerCase()
    .match(
      /(?:^|\b)(\d+)\s*\+?\s*(d|day|days|w|wk|wks|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)\b/u,
    );
  if (!match) return false;
  const count = Number(match[1]);
  const unit = match[2]!;
  if (unit.startsWith("d")) return count > 30;
  if (unit.startsWith("w")) return count * 7 > 30;
  if (unit.startsWith("mo") || unit.startsWith("y")) return count >= 1;
  return false;
}

function createDraft(address: ReviewAddress, part: Card) {
  const value = restoredReview(part);
  const saved = value?.type === "recommended_sources" ? value : undefined;
  const choices = draftField(new Map(saved?.choices));
  const batches = draftField<Batch[]>(saved?.batches ?? []);
  const boards = new Map(
    part.sources.map((site) => [
      site.url,
      { url: site.url, label: site.label ?? jobSiteLabel(site.url) },
    ]),
  );
  const comparing = draftField<Board[] | null>(
    saved?.comparing?.flatMap((url) => boards.get(url) ?? []) ?? null,
  );
  const openings = createOpeningDraft();
  for (const { board, checked, problem, ...row } of saved?.picks ?? []) {
    openings.picks.read().set(openingKey(board, row.url), {
      board,
      checked,
      ...(problem !== undefined ? { problem } : {}),
      row: { ...row, savedJobId: null },
    });
  }
  return {
    conversationId: address.conversationId,
    choices,
    batches,
    busy: draftField(false),
    notice: draftField<string | null>(null),
    comparing,
    openings,
    storage: watchReview(
      part,
      () => ({
        type: "recommended_sources",
        ...address,
        choices: [...choices.read()],
        batches: batches.read(),
        comparing: comparing.read()?.map((site) => site.url) ?? null,
        picks: [...openings.picks.read().values()].flatMap(
          ({ board, checked, row, problem }) =>
            row.url
              ? [
                  {
                    board,
                    checked,
                    problem,
                    title: row.title,
                    location: row.location,
                    postedAt: row.postedAt,
                    url: row.url,
                  },
                ]
              : [],
        ),
      }),
      [choices, batches, comparing, openings.picks],
    ),
  };
}

export type RecommendationDrafts = Map<string, ReturnType<typeof createDraft>>;

export function RecommendedSourcesCard({
  address,
  cardId,
  part,
  actions,
}: {
  cardId: string;
  address: ReviewAddress;
  part: Card;
  actions: AssistantPartActions;
}) {
  const assistant = useAssistant();
  const [saved, setSaved] = useState<Map<string, Match> | null>(null);
  const urls = JSON.stringify(part.sources.map((site) => site.url));
  const examples = JSON.stringify(
    part.sources.map((site) => site.example?.url ?? null),
  );
  const [knownJobs, setKnownJobs] = useState(new Map<string, number>());
  const cache = actions.recommendationDrafts;
  const [draft] = useState(
    () => cache?.get(cardId) ?? createDraft(address, part),
  );
  useEffect(() => {
    cache?.set(cardId, draft);
  }, [cache, cardId, draft]);
  const [selection, setSelection] = useDraftField(draft.choices);
  const [batches, setBatches] = useDraftField(draft.batches);
  const [busy, setBusy] = useDraftField(draft.busy);
  const [notice, setNotice] = useDraftField(draft.notice);
  const [comparing, setComparing] = useDraftField(draft.comparing);
  const previews = useSourcePreviews(true, draft.openings.completed);
  const [loadError, setLoadError] = useState(false);
  const version = useRef(0);
  const mounted = useRef(false);
  // Resolve the current site list even when the message itself was replayed.
  const sync = useCallback(async () => {
    const request = ++version.current;
    try {
      const matches = await window.nestor.jobs.run("match_recommended_sites", {
        urls: JSON.parse(urls) as string[],
        examples: JSON.parse(examples) as (string | null)[],
      });
      if (request !== version.current) return;
      setKnownJobs(
        new Map(
          matches.flatMap(({ savedOpening }) =>
            savedOpening ? [[savedOpening.url, savedOpening.id] as const] : [],
          ),
        ),
      );
      setLoadError(false);
      setSaved(
        new Map(matches.map((match) => [siteComparisonKey(match.url), match])),
      );
    } catch {
      if (request === version.current) setLoadError(true);
    }
  }, [urls, examples]);
  useEffect(() => {
    mounted.current = true;
    void sync();
    const off = window.nestor.jobs.onChange(({ cause }) => {
      if (cause === "sites" || cause === "found") void sync();
    });
    return () => {
      mounted.current = false;
      version.current++;
      off();
    };
  }, [sync]);

  // A board can be suggested through more than one address. Keep every
  // example visible, with just one selection for the underlying site.
  const labels = new Map<string, string>();
  const choices = part.sources.map((site) => {
    const urlKey = siteComparisonKey(site.url);
    const match = saved?.get(urlKey);
    const key = match?.identity ?? urlKey;
    const aliasOf = labels.get(key);
    if (!aliasOf) labels.set(key, site.label ?? jobSiteLabel(site.url));
    return {
      site,
      key,
      aliasOf,
      current: match?.saved,
      picked: selection.get(key) ?? match?.saved?.enabled ?? true,
    };
  });
  const boards = choices.filter(({ aliasOf }) => !aliasOf);
  const checked = boards.filter(({ picked }) => picked);
  const selected = checked.filter(({ current }) => !current);
  const compare = () => {
    const sites = checked.map(({ site }) => ({
      url: site.url,
      label: site.label ?? jobSiteLabel(site.url),
    }));
    setComparing(sites);
    setNotice(null);
    void previews.check(
      sites.filter((site) => !previews.results.has(site.url)),
    );
  };
  const perform = async (action: string, operation: () => Promise<void>) => {
    if (draft.busy.read()) return;
    setBusy(true);
    setNotice(null);
    try {
      await operation();
    } catch (error) {
      setNotice(describeFailure(error, { action }).userMessage);
    } finally {
      setBusy(false);
    }
  };
  const openRoute = (route: string) => {
    if (mounted.current) actions.onOpenRoute(route);
  };
  const opening = useOpeningActions(
    perform,
    setNotice,
    openRoute,
    draft.openings,
  );
  const add = () =>
    perform("add job sites", async () => {
      if (!selected.length) return;
      const result = await window.nestor.jobs.run("add_recommended_sites", {
        sources: selected.map(({ site }) => {
          const entry = { ...site };
          delete entry.example;
          return entry;
        }),
        requestSummary: part.summary,
      });
      if (result.added.length) {
        setBatches((items) => [
          ...items,
          { added: result.added, undoId: result.undoId },
        ]);
      }
      const notes = [];
      if (result.skippedDuplicates.length)
        notes.push(
          `Already in Job sites · ${result.skippedDuplicates.map((site) => site.label).join(", ")}.`,
        );
      if (result.invalid.length)
        notes.push(`Couldn’t add ${result.invalid.join(", ")}.`);
      setNotice(notes.join(" ") || null);
      await sync();
    });
  const undo = (batch: Batch) =>
    perform("undo this addition", async () => {
      if (batch.undoId === null) return;
      const result = await window.nestor.jobs.run("undo_site_change", {
        undoId: batch.undoId,
      });
      setBatches((items) => items.filter((item) => item !== batch));
      setNotice(
        result.skipped
          ? `Removed ${result.changed}. Kept ${result.skipped} later changes.`
          : "Addition undone. Your saved jobs are unchanged.",
      );
      await sync();
    });

  // A follow-up or another chat may have saved one of the displayed
  // postings since the public list was read. Refresh just the local IDs.
  useEffect(() => {
    if (!comparing) return;
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      const byBoard = new Map<string, Set<string>>();
      for (const site of comparing) {
        const result = draft.openings.completed.get(site.url);
        const urls =
          typeof result === "object"
            ? result.openings.flatMap((row) => (row.url ? [row.url] : []))
            : [];
        byBoard.set(site.url, new Set(urls));
      }
      for (const { board, row } of draft.openings.picks.read().values()) {
        if (row.url) byBoard.get(board)?.add(row.url);
      }
      const urls = [
        ...new Set([...byBoard.values()].flatMap((values) => [...values])),
      ];
      if (!urls.length) return;
      try {
        const known = await window.nestor.jobs.run("saved_jobs_by_url", {
          urls,
        });
        if (request !== revision || !known.length) return;
        draft.openings.saved.set((previous) => {
          const next = new Map(previous);
          for (const [board, addresses] of byBoard)
            for (const job of known)
              if (addresses.has(job.url))
                next.set(openingKey(board, job.url), job.id);
          return next;
        });
      } catch {
        if (request === revision)
          setNotice(
            "Couldn’t refresh saved jobs. Check again for current results.",
          );
      }
    };
    void refresh();
    const off = window.nestor.jobs.onChange(({ cause }) => {
      if (cause === "found") void refresh();
    });
    return () => {
      revision++;
      off();
    };
  }, [comparing, draft, setNotice]);

  if (comparing) {
    const unchecked = comparing.filter(
      (site) => !previews.results.has(site.url),
    );
    return (
      <section
        aria-label="Suggested job sites"
        data-assistant-recommended-sources
        className="grid min-w-0 gap-1 rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel-raised) p-3 text-sm"
      >
        <p className="line-clamp-1 font-medium" title={part.summary}>
          {part.summary}
        </p>
        <ReviewStorageWarning storage={draft.storage} />
        {notice && (
          <p className="text-xs wrap-anywhere" role="status">
            {notice}
          </p>
        )}
        <CheckedOpenings
          siteActions={
            <div className="flex flex-wrap items-center gap-1">
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  previews.stop();
                  setComparing(null);
                }}
              >
                <ArrowLeft aria-hidden /> Back to sites
              </Button>
              {previews.waiting ? (
                <Button size="xs" variant="outline" onClick={previews.stop}>
                  Stop checking
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    void previews.check(unchecked.length ? unchecked : comparing)
                  }
                >
                  {unchecked.length ? "Continue checking" : "Check again"}
                </Button>
              )}
            </div>
          }
          onAsk={
            assistant
              ? (pairs) =>
                  assistant.openWith({
                    text: [
                      "Compare these specific openings with my profile. Check the requirements and hiring locations, explain the differences and flag any uncertainty. Leave my jobs and sites unchanged.",
                      ...Array.from(pairs, ([board, urls]) =>
                        [board, ...urls.map((url) => "- " + url)].join("\n"),
                      ),
                    ].join("\n"),
                  })
              : undefined
          }
          sites={comparing}
          results={previews.results}
          opening={opening}
          busy={busy}
          checking={previews.waiting}
          visit={openUrlInJobFinderBrowser}
          perform={perform}
          setNotice={setNotice}
        />
      </section>
    );
  }

  return (
    <section
      aria-label="Suggested job sites"
      data-assistant-recommended-sources
      className="grid min-w-0 gap-3 rounded-(--radius-field) border border-(--control-border) bg-(--surface-panel-raised) p-3 text-sm"
    >
      <p className="font-medium wrap-anywhere">{part.summary}</p>
      <ReviewStorageWarning storage={draft.storage} />
      <ul className="grid min-w-0 divide-y divide-(--surface-panel-border)">
        {choices.map(({ site, key, aliasOf, current, picked }, index) => {
          const label = site.label ?? jobSiteLabel(site.url);
          const example = site.example;
          const address = site.url.replace(/^https?:\/\//, "");
          const sameLabel = choices.some(
            (other) =>
              other.site.url !== site.url &&
              (other.site.label ?? jobSiteLabel(other.site.url)) === label,
          );
          const name = sameLabel ? label + " · " + address : label;
          return (
            <li
              className="grid min-w-0 gap-1.5 py-2 first:pt-0 last:pb-0"
              key={key + index}
            >
              <div className="flex items-start gap-2">
                <label className="flex min-w-0 flex-1 items-start gap-2">
                  {aliasOf ? null : (
                    <Checkbox
                      aria-label={`${current ? "Compare" : "Add"} ${name}`}
                      disabled={busy || !saved || loadError}
                      checked={picked}
                      onCheckedChange={(checked) =>
                        setSelection((previous) =>
                          new Map(previous).set(key, checked === true),
                        )
                      }
                    />
                  )}
                  <span className="min-w-0 wrap-anywhere font-medium">
                    {label}
                    {aliasOf && !current && (
                      <span className="block font-normal text-foreground-muted">
                        Same job site as {aliasOf}
                      </span>
                    )}
                    {current && (
                      <span className="block font-normal text-foreground-muted">
                        {current.enabled
                          ? "In Job sites"
                          : "In Job sites · Off"}
                      </span>
                    )}
                  </span>
                </label>
                <button
                  className="shrink-0 text-(--link)"
                  type="button"
                  title={site.url}
                  aria-label={`Open ${name}`}
                  onClick={() => openUrlInJobFinderBrowser(site.url)}
                >
                  <ExternalLink aria-hidden className="size-4" />
                </button>
              </div>
              <div className="grid min-w-0 gap-1 pl-6 text-xs leading-5 text-foreground-soft wrap-anywhere">
                <p className="text-foreground-muted">
                  {[address, site.region].filter(Boolean).join(" · ")}
                </p>
                {site.reason && <p>{site.reason}</p>}
                {example && (
                  <div className="flex min-w-0 flex-wrap items-center justify-between gap-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        title={example.url}
                        className="text-left text-(--link) underline-offset-4 hover:underline"
                        onClick={() => openUrlInJobFinderBrowser(example.url)}
                      >
                        {[
                          example.title,
                          example.location,
                          example.posted && `posted ${formatExampleDate(example.posted)}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}{" "}
                        <ExternalLink aria-hidden className="inline size-3" />
                      </button>
                      {isObservedExampleStale(example.posted) && (
                        <span
                          className="inline-flex shrink-0 items-center rounded-full border border-(--control-border) bg-(--surface-panel) px-1.5 py-0.5 text-xs leading-4 font-medium text-foreground-muted"
                          data-example-stale
                        >
                          Older than 30d
                        </span>
                      )}
                    </span>
                    <OpeningAction
                      name={
                        sameLabel
                          ? example.title + " at " + name
                          : example.title
                      }
                      board={site.url}
                      disabled={busy}
                      opening={opening}
                      row={{
                        title: example.title,
                        url: example.url,
                        savedJobId: knownJobs.get(example.url) ?? null,
                      }}
                    />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {loadError ? (
        <div role="alert">
          Couldn’t check your saved sites.{" "}
          <Button variant="ghost" size="sm" onClick={() => void sync()}>
            Try again
          </Button>
        </div>
      ) : !saved ? (
        <p role="status">Checking saved sites…</p>
      ) : (
        boards.length > 0 && (
          <div className="grid gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                disabled={busy || !checked.length}
                size="sm"
                onClick={compare}
              >
                Compare openings
              </Button>
              {boards.some(({ current }) => !current) && (
                <Button
                  variant="outline"
                  disabled={busy || !selected.length}
                  size="sm"
                  onClick={() => void add()}
                >
                  {selected.length === 0
                    ? "Add selected sites"
                    : selected.length === 1
                      ? "Add 1 site"
                      : `Add ${selected.length} sites`}
                </Button>
              )}
              {boards.length > 1 && (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    setSelection(
                      new Map(
                        boards.map(({ key }) => [
                          key,
                          checked.length !== boards.length,
                        ]),
                      ),
                    )
                  }
                >
                  {checked.length === boards.length
                    ? "Clear selection"
                    : "Select all"}
                </Button>
              )}
            </div>
            <p className="text-xs text-foreground-muted">
              Compare checks the selected sites. Only added sites turn on for
              future searches.
            </p>
          </div>
        )
      )}
      {batches.map((batch) => {
        const { added, undoId } = batch;
        const live = added.filter((site) => {
          const match = saved?.get(siteComparisonKey(site.url))?.saved;
          return match?.enabled && match.id === site.id;
        });
        return (
          <div
            key={added[0]!.id}
            className="flex flex-wrap items-center gap-2 border-t border-(--surface-panel-border) pt-2"
          >
            <span className="text-xs text-foreground-soft" role="status">
              {added.length === 1
                ? `Added ${added[0]!.label}.`
                : `Added ${added.length} sites.`}
            </span>
            {undoId !== null && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => void undo(batch)}
              >
                Undo
              </Button>
            )}
            {live.length > 0 && actions.onReadSites && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy || loadError}
                onClick={() =>
                  void perform("start a search", async () =>
                    setNotice(
                      await searchSelectedSites(live, {
                        ...actions,
                        onOpenRoute: openRoute,
                      }),
                    ),
                  )
                }
              >
                <Search aria-hidden />
                {live.length === 1
                  ? "Search 1 site now"
                  : `Search ${live.length} sites now`}
              </Button>
            )}
          </div>
        );
      })}
      {notice && (
        <p className="text-xs wrap-anywhere" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}
