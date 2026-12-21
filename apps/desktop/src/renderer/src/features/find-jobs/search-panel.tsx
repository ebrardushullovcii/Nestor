import { HintTip } from "@renderer/components/ui/tooltip";
import {
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type DailyRunState,
  type JobSearchSettings,
  type JobSearchStatus,
  type JobSiteSelection,
} from "@nestor/contracts";
import { CircleStop, Plus, Search, X } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { memo, useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { ProgressBar } from "@renderer/components/ui/progress-bar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@renderer/components/ui/select";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";

import { describeAge, plural } from "@renderer/features/job-lists";
import { FitText } from "@renderer/components/ui/fit-text";
import { cn } from "@renderer/lib/cn";
import {
  JOB_FINDER_ROUTE_PATHS,
  JOB_FINDER_SETTINGS_AI_HREF,
} from "@renderer/features/job-finder/lib/job-finder-route-hrefs";
import { stoppedSearch } from "./paused-search";
import {
  adoptSearchSettings,
  createInitialSearchDraft,
  readStoredSearchSiteSelection,
  writeStoredSearchSiteSelection,
} from "./search-site-selection";
import { ManageSitesLink, SitePicker } from "./site-picker";
import { SiteResults, useKeepReading } from "./site-results";

const DEPTH: readonly SegmentedControlOption<JobSearchSettings["depth"]>[] = [
  {
    value: "quick",
    label: "Quick",
    title:
      "Reads the newest listings first. Use Continue reading to check the rest later.",
  },
  {
    value: "thorough",
    label: "Thorough",
    title: "Reads all available listings on each site. This can take longer.",
  },
];
const POSTED: readonly SegmentedControlOption<
  JobSearchSettings["postedWithin"]
>[] = [
  { value: "week", label: "Week", title: "Search the past 7 days on dated boards. Employer feeds can still include older active openings." },
  { value: "month", label: "Month", title: "Search the past 30 days on dated boards. Employer feeds can still include older active openings." },
  { value: "any", label: "Any time", title: "Search without a posting date preference." },
];

function Choice(props: {
  label: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("flex shrink-0 items-center gap-2", props.className)}>
      <span className="text-(length:--text-small) text-foreground-muted">
        {props.label}
      </span>
      {props.children}
    </div>
  );
}

function sitesSettled(search: NonNullable<JobSearchStatus["search"]>): boolean {
  return search.sourcesTotal > 0 && search.sourcesDone === search.sourcesTotal;
}

/**
 * A running search in plain words: "Reading 3 of 5 sites · 4 new jobs". The
 * reader's machinery (HTTP and browser queues) stays in the site report.
 */
function runningLine(status: JobSearchStatus): {
  text: string;
  detail: string | undefined;
  percent: number | null;
} {
  const search = status.search!;
  // The AI account refused its calls: the search keeps its queue and goes
  // on by itself once the account lets calls through again. Nestor's own
  // bundled key asks nothing of the person.
  if (status.parked)
    return {
      text: status.parked.requestRejected
        ? "Paused · Nestor sent an invalid AI request"
        : status.parked.owner === "nestor"
          ? "Paused · Nestor's AI service is paused; this search continues when it is back"
          : "Paused · your AI account needs you (see Needs you)",
      detail: status.parked.providerMessage
        ? `${status.parked.message} The AI service says: “${status.parked.providerMessage}”`
        : status.parked.message,
      percent: null,
    };
  if (status.progress?.providerWaiting)
    return {
      text: "Waiting for the AI provider",
      detail: "Search and fit will continue when the provider is ready.",
      percent: null,
    };
  const checkingFit = sitesSettled(search);
  const fitRemaining = status.fitChecking ?? 0;
  const fitActive = status.progress?.fitActive ?? 0;
  const fitQueued = status.progress?.fitQueued ?? 0;
  const needsYou = status.progress?.needsYou ?? 0;
  const failed = status.progress?.failed ?? 0;
  const unfinished = failed + (status.progress?.partial ?? 0);
  const working = status.sources.filter((s) => s.state === "searching");
  const parts = [
    checkingFit
      ? "Checking fit"
      : `Reading ${Math.min(search.sourcesDone + 1, search.sourcesTotal).toLocaleString()} of ${plural(search.sourcesTotal, "site")}`,
    ...(checkingFit && unfinished
      ? [`${plural(unfinished, "site")} unfinished`]
      : []),
    ...(checkingFit && !unfinished && !needsYou
      ? [`${plural(search.sourcesTotal, "site")} read`]
      : []),
    plural(search.added, "new job"),
    ...(search.scored > 0 ? [`${search.scored.toLocaleString()} scored`] : []),
    ...(checkingFit && fitRemaining > 0
      ? [`${fitRemaining.toLocaleString()} remaining`]
      : []),
    ...(failed > 0 ? [`${plural(failed, "site")} could not be read`] : []),
    ...(needsYou > 0
      ? [`${plural(needsYou, "site")} ${needsYou === 1 ? "needs" : "need"} you`]
      : []),
  ];
  const detail =
    working.length > 0
      ? `Now: ${working.map((s) => (s.message ? `${s.label}: ${s.message}` : s.label)).join(" · ")}`
      : checkingFit && fitActive > 0
        ? `Scoring ${plural(fitActive, "job")} now${fitQueued > 0 ? ` · ${fitQueued.toLocaleString()} queued` : ""}`
        : undefined;
  const percent =
    !checkingFit && search.sourcesTotal > 0
      ? (search.sourcesDone / search.sourcesTotal) * 100
      : checkingFit && search.scored > 0 && fitRemaining > 0
        ? Math.min(99, (search.scored / (search.scored + fitRemaining)) * 100)
        : null;
  return {
    text: parts.join(" · "),
    detail,
    percent,
  };
}

function compactSearchCounts(
  search: NonNullable<JobSearchStatus["search"]>,
): string {
  if (search.added) return plural(search.added, "new job");
  if (search.merged) return `${search.merged.toLocaleString()} updated`;
  if (search.alreadySaved)
    return `${search.alreadySaved.toLocaleString()} already saved`;
  return "nothing new";
}

/**
 * The last search's outcome in shorter words for a narrow line, longest
 * first: the full line, then without the merged and already-saved counts,
 * then only when it ran. A line is shown whole or replaced by a shorter one,
 * never cut mid-word.
 */
export function lastSearchLines(status: JobSearchStatus): string[] {
  const full = lastSearchLine(status);
  const search = status.search;
  if (!full || !search) return [];
  const { failed, needsYou, partial } = status.progress ?? {};
  if (failed) {
    // A stopped or failed search can also have a specific unread-site count.
    return [
      full,
      `Could not read ${plural(failed, "site")}.`,
      `${plural(failed, "site")} failed`,
      `${failed.toLocaleString()} failed`,
    ];
  }
  if (search.state === "stopped") {
    const pending = stoppedSearch(status);
    const short = pending
      ? `Stopped with ${plural(pending.unfinished, "site")} unfinished.`
      : "Search stopped.";
    return [...new Set([full, short, "Search stopped.", "Stopped"])];
  }
  if (search.state === "failed") return [full, "Search failed.", "Failed"];
  if (needsYou) {
    return [
      full,
      `${plural(needsYou, "site")} ${needsYou === 1 ? "needs" : "need"} you.`,
      `${needsYou.toLocaleString()} need you`,
    ];
  }
  if (partial) {
    return [
      full,
      `${partial.toLocaleString()} more ${partial === 1 ? "site" : "sites"} to read.`,
      `${partial.toLocaleString()} left`,
    ];
  }
  const when = describeAge(search.finishedAt ?? search.startedAt) ?? "";
  const short = `Last search ${when}: ${compactSearchCounts(search)}.`;
  return [...new Set([full, short, `Searched ${when}.`])];
}

export function lastSearchLine(status: JobSearchStatus): string | null {
  const search = status.search;
  if (!search || search.state === "running") return null;
  const when = describeAge(search.finishedAt ?? search.startedAt) ?? "";
  const failed = status.progress?.failed ?? 0;
  const needsYou = status.progress?.needsYou ?? 0;
  const pending = stoppedSearch(status);
  const stopped = search.state === "stopped";
  const partialCount = status.progress?.partial ?? 0;
  const partial = partialCount > 0;
  const problems = [
    ...(failed > 0
      ? [
          `${failed} of ${plural(search.sourcesTotal, "site")} could not be read`,
        ]
      : []),
    ...(needsYou > 0
      ? [`${plural(needsYou, "site")} ${needsYou === 1 ? "needs" : "need"} you`]
      : []),
  ].join("; ");
  const saved = search.alreadySaved
    ? `, ${search.alreadySaved.toLocaleString()} already saved`
    : "";
  const facts = [];
  if (search.added || search.merged || search.alreadySaved || problems) {
    facts.push(plural(search.added, "new job") + saved);
  }
  if (problems) facts.push(problems);
  if (pending) facts.push(`${plural(pending.unfinished, "site")} unfinished`);
  if (partial && facts.length > 0)
    facts.push(`${partialCount.toLocaleString()} more ${partialCount === 1 ? "site" : "sites"} to read`);
  if (search.state === "failed" && !problems) {
    facts.push(
      `stopped with a problem${search.error ? `: ${search.error}` : ""}`,
    );
  }
  if (!facts.length && !stopped)
    facts.push(partial ? "more to read" : "nothing new");
  // The merge counter includes jobs already saved before this search as
  // well as repeat sightings of jobs added during it.
  const merges = search.merged
    ? ` Merged ${plural(search.merged, "duplicate sighting")}.`
    : "";
  const label = stopped ? `Search stopped ${when}` : `Last search ${when}`;
  return `${label}${facts.length ? ": " + facts.join(" · ") : ""}.${merges}`;
}

/**
 * One row of choices before a search - anything specific, which sites, how
 * long each gets, how recent a listing must be - and the button that starts
 * it, then one status line: the last search's outcome, or this search's
 * progress while it runs. How close a fit to show is not a search choice:
 * it only decides which found jobs the list shows (ADR 0041), so it lives
 * with the list's own tools, and a search records it as its pickiness.
 * The card keeps one height from idle to running to done: the choices stay
 * (held while a search runs), Search turns into Stop, the progress replaces
 * the "Last search…" line, and a hairline along the card's bottom edge shows
 * how far it got. "What each site found" opens over the list instead of
 * pushing it down.
 */
export const SearchPanel = memo(function SearchPanel(props: {
  status: JobSearchStatus;
  starting: boolean;
  error: string | null;
  onDismissError?: (() => void) | undefined;
  onStart: (settings: JobSearchSettings) => void;
  onRetry?: (() => void) | undefined;
  onStop: () => void;
  onRescoreMissingStale?: (() => void) | undefined;
  /** Turned-on sites, once known; 0 makes "Add a job site" the way on. */
  siteTotal?: number | null;
  onSiteTotal?: (total: number) => void;
  /**
   * The status line stands elsewhere (beside the list's tabs, where a wide
   * screen has room), so the card is one row of choices.
   */
  statusApart?: boolean;
}) {
  const navigate = useNavigate();
  const noSites = props.siteTotal === 0;
  const search = props.status.search;
  const last = search?.settings ?? null;
  const running = search?.state === "running";
  const [{ draft, adopted }, setDraftState] = useState(() =>
    createInitialSearchDraft(search, readStoredSearchSiteSelection()),
  );
  useEffect(() => {
    // The last search's choices arrive after the first paint.
    if (!adopted && search) {
      setDraftState((current) => adoptSearchSettings(current, search));
    }
  }, [adopted, search]);
  const set = <K extends "note" | "depth" | "postedWithin">(
    key: K,
    value: JobSearchSettings[K],
  ) => {
    if (running) return;
    setDraftState((current) => ({
      ...current,
      draft: { ...current.draft, [key]: value },
      explicit:
        key === "depth" || key === "postedWithin"
          ? { ...current.explicit, [key]: true }
          : current.explicit,
    }));
  };
  const setSites = (value: JobSiteSelection) => {
    if (running) return;
    writeStoredSearchSiteSelection(value);
    setDraftState((current) => ({
      ...current,
      draft: { ...current.draft, sites: value },
      explicit: { ...current.explicit, sites: true },
    }));
  };

  const standaloneFitting = !running && props.status.fitRunning === true;
  // A search launched from an Assistant card can have a different site
  // selection. Show what is running without replacing the person's draft.
  const settings = running && last ? last : draft;
  const progress = running ? runningLine(props.status) : null;
  const standalonePercent =
    standaloneFitting &&
    (props.status.fitPassScored ?? 0) > 0 &&
    (props.status.fitChecking ?? 0) > 0
      ? Math.min(
          99,
          (props.status.fitPassScored! /
            (props.status.fitPassScored! + props.status.fitChecking!)) *
            100,
        )
      : null;

  return (
    <section
      aria-label="Search"
      className={cn(
        // shrink-0: the page column is a flex column; a card that clips
        // (overflow-hidden) could otherwise be squeezed to a sliver when
        // larger text or zoom leaves the column short of height.
        "@container/search surface-panel-shell relative shrink-0 overflow-hidden rounded-(--radius-panel) border border-(--surface-panel-border) px-3",
        // One row of choices (the status line sits beside the tabs): an even
        // 6px around it, so the list below gets the height back.
        props.statusApart ? "py-1.5" : "pt-3 pb-2",
      )}
      data-search-running={running || undefined}
    >
      {/* One wrapping row set. Wide: the choices and Search, then the
          status line under them. Narrow (1024 beside the docked assistant):
          the note, sites and depth, then Posted, the status line and Search,
          so the card is two rows, not three. */}
      <form
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (!running) {
            writeStoredSearchSiteSelection(draft.sites);
            setDraftState((current) =>
              current.explicit.sites
                ? current
                : {
                    ...current,
                    explicit: { ...current.explicit, sites: true },
                  },
            );
            props.onStart(draft);
          }
        }}
      >
        <fieldset className="contents" disabled={running}>
          <Input
            aria-label="Anything specific for this search (optional)"
            className="order-1 min-w-40 flex-1"
            maxLength={500}
            onChange={(event) => set("note", event.target.value)}
            // Short enough to read whole at the card's narrowest (beside
            // the docked assistant); the field's label says it's optional.
            placeholder="Anything specific?"
            size="toolbar"
            value={settings.note}
          />
          <div className="order-2 shrink-0">
            <SitePicker
              onChange={setSites}
              {...(props.onSiteTotal
                ? { onEnabledTotal: props.onSiteTotal }
                : {})}
              value={settings.sites}
            />
          </div>
          <SegmentedControl
            className="order-3 shrink-0"
            label="How to search"
            onValueChange={(value) => set("depth", value)}
            options={DEPTH}
            value={settings.depth}
          />
          {/* Wide, the three dates are one segmented choice. In a narrow
              card they fold into one compact menu that opens the second
              row. */}
          <div className="hidden @4xl/search:contents">
            <Choice className="order-3" label="Posted">
              <SegmentedControl
                label="What to keep by posting date"
                onValueChange={(value) => set("postedWithin", value)}
                options={POSTED}
                value={settings.postedWithin}
              />
            </Choice>
          </div>
          <div className="contents @4xl/search:hidden">
            <Select
              disabled={running}
              onValueChange={(value) =>
                set("postedWithin", value as JobSearchSettings["postedWithin"])
              }
              value={settings.postedWithin}
            >
              <SelectTrigger
                aria-label="Posted: what to keep by posting date"
                className="order-5 w-auto shrink-0"
                size="toolbar"
              >
                <span className="text-foreground-muted">Posted</span>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {POSTED.map((option) => (
                  <SelectItem key={option.value} value={option.value} title={option.title}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </fieldset>
        {running ? (
          <div className="order-7 ml-auto flex flex-wrap gap-2 @4xl/search:order-4">
            {props.onRetry ? (
              <Button
                onClick={props.onRetry}
                pending={props.starting}
                size="toolbar"
                type="button"
              >
                Try again
              </Button>
            ) : null}
            <Button
              className="min-w-32"
              onClick={props.onStop}
              size="toolbar"
              title="Stop this search. Jobs found so far stay."
              type="button"
              variant="outline"
            >
              <CircleStop aria-hidden="true" />
              Stop search
            </Button>
          </div>
        ) : noSites ? (
          // A search reads the sites turned on in Profile; with none, the
          // way on is adding one, not a Search that cannot work.
          <Button
            className="order-7 ml-auto @4xl/search:order-4"
            onClick={() => void navigate(JOB_FINDER_ROUTE_PATHS.profileSources)}
            size="toolbar"
            type="button"
          >
            <Plus aria-hidden="true" />
            Add a job site
          </Button>
        ) : (
          <Button
            className="order-7 ml-auto min-w-32 @4xl/search:order-4"
            disabled={
              "ids" in settings.sites && settings.sites.ids.length === 0
            }
            pending={props.starting}
            size="toolbar"
            type="submit"
          >
            <Search aria-hidden="true" />
            Search
          </Button>
        )}
        {props.statusApart ? null : (
          <>
            <div
              aria-hidden="true"
              className="order-4 h-0 basis-full @4xl/search:order-5"
            />
            {/* Its own row at every width: beside Posted and Search in a
                narrow card (1024 beside the docked assistant) it had no
                room left and no line fitted, so the last search vanished. */}
            <SearchStatus
              className="order-8 min-w-0 basis-full @4xl/search:order-6"
              error={props.error}
              noSites={noSites}
              onDismissError={props.onDismissError}
              onRescoreMissingStale={props.onRescoreMissingStale}
              status={props.status}
            />
          </>
        )}
      </form>
      {progress ? (
        <ProgressBar
          ariaLabel="Search progress"
          className="absolute inset-x-0 bottom-0 h-0.5 bg-(--surface-progress-track)"
          indeterminate={progress.percent === null}
          percent={progress.percent}
        />
      ) : standaloneFitting ? (
        <ProgressBar
          ariaLabel="Fit scoring progress"
          className="absolute inset-x-0 bottom-0 h-0.5 bg-(--surface-progress-track)"
          indeterminate={standalonePercent === null}
          percent={standalonePercent}
        />
      ) : null}
    </section>
  );
});

export function continueReadingTooltip(
  status: JobSearchStatus,
  dailyRunActive = false,
): string {
  if (dailyRunActive) {
    return "Daily run is active — wait for it to finish or stop it first";
  }
  const unfinishedNames: string[] = [];
  const seen = new Set<string>();
  for (const source of status.sources) {
    if (
      source.state === "partial" ||
      source.state === "failed" ||
      source.state === "stopped" ||
      source.state === "waiting"
    ) {
      const label = source.label.trim();
      if (label && !seen.has(label)) {
        seen.add(label);
        unfinishedNames.push(label);
      }
    }
  }
  const partial = status.progress?.partial ?? 0;
  const failed = status.progress?.failed ?? 0;
  const stoppedCount = stoppedSearch(status)?.unfinished ?? 0;
  const total = Math.max(
    unfinishedNames.length,
    stoppedCount > 0 ? stoppedCount : partial + failed,
  );
  if (unfinishedNames.length > 0) {
    const shown = unfinishedNames.slice(0, 5).join(", ");
    const moreCount = Math.max(
      0,
      total - Math.min(unfinishedNames.length, 5),
    );
    return moreCount > 0
      ? `Finish reading ${plural(total, "site")} from the last search: ${shown}, and ${moreCount} more`
      : `Finish reading ${plural(total, "site")} from the last search: ${shown}`;
  }
  if (total > 0) {
    return `Finish reading ${plural(total, "site")} that didn't complete in the last search`;
  }
  return "Finish reading unfinished sites from the last search";
}

/**
 * The search's one status line: an error, this search's progress while it
 * runs, or the last search's outcome; then Keep reading and "What each site
 * found". Each line is shown whole or in shorter words, never cut mid-word.
 */
/**
 * The status line's one fit action (Score, Re-score, Retry scoring, Stop
 * scoring) keeps one width, so a fit pass flipping between running and idle
 * never shifts the line beside it.
 */
const FIT_ACTION_CLASS = "shrink-0 min-w-32";

export function SearchStatus(props: {
  status: JobSearchStatus;
  error: string | null;
  noSites: boolean;
  onDismissError?: (() => void) | undefined;
  onRescoreMissingStale?: (() => void) | undefined;
  className?: string;
}) {
  const more = useKeepReading();
  const navigate = useNavigate();
  const dailyBridge = window.nestor?.dailyRun;
  const [dailyRunActive, setDailyRunActive] = useState(false);
  const [fitPending, setFitPending] = useState(false);
  const [fitError, setFitError] = useState<string | null>(null);
  const statusRef = useRef<HTMLDivElement | null>(null);
  const dismissButtonRef = useRef<HTMLButtonElement | null>(null);
  const pendingFocusRestoreRef = useRef(false);
  useEffect(() => {
    if (!dailyBridge) {
      setDailyRunActive(false);
      return undefined;
    }
    let cancelled = false;
    const isCycleActive = (next: DailyRunState) =>
      next.activeCycle !== null &&
      (next.activeCycle.status === "running" ||
        next.activeCycle.status === "paused");
    void dailyBridge
      .getState()
      .then((initial) => {
        if (!cancelled) setDailyRunActive(isCycleActive(initial));
      })
      .catch(() => undefined);
    const unsub = dailyBridge.onChange((next) => {
      if (!cancelled) setDailyRunActive(isCycleActive(next));
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [dailyBridge]);
  const partial = props.status.progress?.partial ?? 0;
  const running = props.status.search?.state === "running";
  const stoppedWithSites = stoppedSearch(props.status) !== null;
  const remaining = props.status.fitChecking ?? 0;
  const rechecking = props.status.fitRechecking ?? 0;
  const deferred = props.status.fitDeferred ?? 0;
  const waitingOnApply = props.status.fitWaitingOnApply === true;
  const passScored = props.status.fitPassScored ?? 0;
  const fitActive = props.status.progress?.fitActive ?? 0;
  const fitting = props.status.fitRunning === true;
  const progress = running ? runningLine(props.status) : null;
  const scoreRetry =
    !running && !fitting && remaining > 0 && Boolean(props.status.fitError);
  const needsSetup =
    scoreRetry && props.status.fitError === AI_MODEL_NOT_CONFIGURED_MESSAGE;
  const scorePending =
    !running &&
    !fitting &&
    remaining > 0 &&
    !props.status.fitError &&
    !waitingOnApply;
  const scoreDeferred =
    !running && !fitting && remaining === 0 && deferred > 0;
  const fitAction = (command: "retry_fit" | "stop_search") => {
    setFitPending(true);
    setFitError(null);
    void window.nestor.jobs
      .run(command, {})
      .catch((reason: unknown) => {
        const cleaned =
          reason instanceof Error
            ? reason.message.replace(
                /^Error invoking remote method '[^']+': (Error: )?/u,
                "",
              )
            : "";
        setFitError(
          cleaned ||
            (command === "stop_search"
              ? "Could not stop fit scoring. Your saved jobs are kept."
              : "Could not continue fit scoring. Your saved jobs are kept."),
        );
      })
      .finally(() => setFitPending(false));
  };
  useEffect(() => {
    if (running || fitting) setFitError(null);
  }, [running, fitting]);
  const failedCount = props.status.progress?.failed ?? 0;
  const failed = failedCount > 0;
  const hasFitAction = scoreRetry || scorePending || (!running && fitting);
  // A settled site can still have unread postings. The same command queues
  // them on the running search while its saved jobs are being scored.
  const canContinue =
    (partial > 0 || failed || stoppedWithSites) &&
    (!running || (!props.status.parked && sitesSettled(props.status.search!)));
  const crowded = hasFitAction && canContinue;
  const recoveryPadding = cn(
    crowded && "@max-[45rem]/search-status:px-2",
    needsSetup && "@max-[42rem]/search-status:px-1.5",
  );
  // Keep "Retry scoring (N)" unambiguous beside failed-site counts (T4, D3):
  // only trim "search" off "Continue search" when Set up AI also competes for space.
  const continueDetail = cn(
    needsSetup && "@max-[46rem]/search-status:sr-only",
  );
  const fitActionClass = cn(
    FIT_ACTION_CLASS,
    crowded && "@max-[45rem]/search-status:min-w-0",
    recoveryPadding,
  );
  const displayedError:
    | { source: "search"; message: string }
    | { source: "fit"; message: string }
    | { source: "more"; message: string }
    | null = props.error
    ? { source: "search", message: props.error }
    : fitError
      ? { source: "fit", message: fitError }
      : canContinue && more.error
        ? { source: "more", message: more.error }
        : null;
  const actionError = displayedError?.message ?? null;
  const errorMessage =
    actionError ??
    (!running && props.status.fitError === NESTOR_REQUEST_REJECTED_MESSAGE
      ? NESTOR_REQUEST_REJECTED_MESSAGE
      : null);
  const errorSummary =
    failed && !running && errorMessage
      ? `${failedCount.toLocaleString()} failed · ${errorMessage}`
      : errorMessage;
  const fitNote = needsSetup
    ? ` Set up AI to score ${plural(remaining, "saved job")}.`
    : scoreRetry
    ? ` Fit scoring did not finish. ${plural(remaining, "saved job")} ${remaining === 1 ? "needs" : "need"} a fit score. Retry scoring continues from saved listings.`
    : !running && !fitting && remaining > 0 && waitingOnApply
      ? ` ${plural(remaining, "saved job")} waiting for fit while Apply finishes.`
      : scorePending
        ? `${
            rechecking >= remaining
              ? ` ${plural(remaining, "saved job")} ${remaining === 1 ? "has" : "have"} a pending fit update`
              : ` ${plural(remaining, "saved job")} ${remaining === 1 ? "still needs" : "still need"} a fit score`
          }${deferred > 0 ? ` (${deferred.toLocaleString()} more with an earlier score)` : ""}.`
        : scoreDeferred
          ? ` ${plural(deferred, "total saved job")} ${deferred === 1 ? "has" : "have"} an earlier fit score.`
          : "";
  const extra = `${fitNote}${
    partial > 0
      ? props.status.search?.settings.depth === "quick"
        ? ` Quick didn’t finish reading ${plural(partial, "site")}.`
        : ` ${plural(partial, "site")} still ${partial === 1 ? "needs" : "need"} a full read.`
      : ""
  }`;
  const lines = lastSearchLines(props.status);
  const idle =
    lines.length > 0
      ? [
          `${lines[0]}${extra}`,
          ...(needsSetup && !failed ? [fitNote.trim()] : []),
          ...lines,
        ]
      : fitNote.trim()
        ? [fitNote.trim()]
        : props.noSites
          ? // The card's Add a job site and the list below say it once.
            []
          : [
              "No search yet. Choose your sites and press Search.",
              "No search yet.",
            ];
  const summaryHint = deferred > 0 && props.status.search?.alreadySaved
    ? `${idle[0]} “Already saved” counts jobs seen again in this search. Earlier scores cover open jobs in Found across all searches.`
    : idle[0];
  const progressParts = progress?.text.split(" · ") ?? [];
  const standaloneStatus = props.status.progress?.providerWaiting
    ? "Waiting for the AI provider"
    : remaining > 0
      ? passScored > 0
        ? `Checking fit for ${plural(remaining, "saved job")} (${passScored.toLocaleString()} scored)…`
        : fitActive > 0
          ? `Checking fit for ${plural(remaining, "saved job")} (${fitActive.toLocaleString()} in progress)…`
          : `Checking fit for ${plural(remaining, "saved job")}…`
      : "Updating saved matches…";
  // One line in shorter words, never wrapped: beside the tabs this line
  // wrapped to two in a narrow room, so the status grew 7px and every row
  // below it moved down 5px and back as scoring started and stopped.
  const standaloneCandidates = [
    ...new Set(
      props.status.progress?.providerWaiting
        ? [standaloneStatus, "Waiting for AI"]
        : remaining > 0
          ? [
              standaloneStatus,
              `Checking fit for ${plural(remaining, "saved job")}…`,
              `Checking fit for ${plural(remaining, "job")}…`,
              "Checking fit…",
            ]
          : [standaloneStatus, "Updating matches…"],
    ),
  ];
  const restoreStatusFocus = useCallback(() => {
    const container = statusRef.current;
    if (!container) return;
    const adjacentButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>("button:not([disabled])"),
    ).find((button) => button !== dismissButtonRef.current);
    if (adjacentButton) {
      adjacentButton.focus();
      return;
    }
    const form = container.closest("form");
    const formControl = form?.querySelector<HTMLElement>(
      'button[type="submit"]:not([disabled]), button:not([disabled])',
    );
    if (
      props.noSites &&
      idle.length === 0 &&
      formControl &&
      formControl !== dismissButtonRef.current
    ) {
      formControl.focus();
      return;
    }
    container.focus();
  }, [idle.length, props.noSites]);
  useEffect(() => {
    if (!pendingFocusRestoreRef.current || actionError !== null) return;
    pendingFocusRestoreRef.current = false;
    if (
      document.activeElement === null ||
      document.activeElement === document.body ||
      document.activeElement === dismissButtonRef.current
    ) {
      restoreStatusFocus();
    }
  }, [actionError, restoreStatusFocus]);
  const dismissActionError = () => {
    if (!displayedError) return;
    const hasRemainingError =
      (displayedError.source === "search" &&
        Boolean(fitError || (canContinue && more.error))) ||
      (displayedError.source === "fit" && Boolean(canContinue && more.error));
    if (!hasRemainingError) {
      pendingFocusRestoreRef.current = true;
      restoreStatusFocus();
    } else {
      pendingFocusRestoreRef.current = false;
    }
    if (displayedError.source === "search") {
      props.onDismissError?.();
    } else if (displayedError.source === "fit") {
      setFitError(null);
    } else {
      more.clearError();
    }
  };
  return (
    <div
      className={cn(
        // With nothing to say and no action (no sites yet: the card's Add a
        // job site and the list say it), the row folds away instead of
        // leaving a blank band under the card's choices.
        "@container/search-status flex min-h-8 min-w-0 flex-wrap items-center gap-2 [&:has(>[data-status-spacer]:only-child)]:hidden",
        props.className,
      )}
      data-search-status
      ref={statusRef}
      tabIndex={-1}
    >
      {errorSummary ? (
        <div className="flex min-w-0 flex-[1_1_10rem] items-center gap-1.5">
          <span
            aria-hidden="true"
            className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
          />
          <p
            className="min-w-0 flex-1 truncate text-(length:--text-small) text-foreground"
            role="alert"
            title={errorSummary}
          >
            {errorSummary}
          </p>
          {actionError ? (
            <Button
              aria-label="Dismiss search error"
              onClick={dismissActionError}
              ref={dismissButtonRef}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <X aria-hidden="true" />
            </Button>
          ) : null}
        </div>
      ) : !running && fitting && !failed ? (
        <FitText
          boxClassName="min-w-0 flex-[1_1_10rem]"
          candidates={standaloneCandidates}
          className="text-(length:--text-small)"
          lineProps={{ role: "status" }}
        />
      ) : progress ? (
        <FitText
          boxClassName="min-w-0 flex-1"
          candidates={[
            progress.text,
            progressParts.slice(0, 2).join(" · "),
            progressParts[0] ?? "",
          ].filter((line, index, all) => line && all.indexOf(line) === index)}
          className="text-(length:--text-small) text-foreground"
          lineProps={{
            "aria-live": "polite",
            "data-search-progress": true,
          }}
          {...(progress.detail ? { title: progress.detail } : {})}
        />
      ) : idle.length === 0 ? (
        <span className="flex-1" data-status-spacer />
      ) : (
        <HintTip
          content={fitting ? `${standaloneStatus} ${summaryHint}` : summaryHint}
        >
          <span
            className={cn(
              "flex flex-1 items-center gap-1.5 rounded-(--radius-small) focus-ring",
              failed ? "min-w-24" : "min-w-0",
              failed && hasFitAction &&
                "rounded-r-none border-r border-(--surface-panel-border) pr-2",
            )}
            tabIndex={0}
          >
            {failed ? (
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
              />
            ) : null}
            <FitText
              candidates={
                fitting
                  ? [`${failedCount.toLocaleString()} failed · ${standaloneStatus}`, ...lines]
                  : [...new Set(idle)]
              }
              className={cn(
                "text-(length:--text-small) tabular-nums",
                failed ? "text-foreground" : "text-foreground-muted",
              )}
              keepShortest={failed}
              lineProps={fitting ? { role: "status" } : {}}
              title={null}
            />
          </span>
        </HintTip>
      )}
      {needsSetup ? (
        <Button
          className={cn("shrink-0", recoveryPadding)}
          type="button"
          size="toolbar"
          variant="outline"
          onClick={() => void navigate(JOB_FINDER_SETTINGS_AI_HREF)}
          title={AI_MODEL_NOT_CONFIGURED_MESSAGE}
        >
          Set up AI
        </Button>
      ) : null}
      {scoreRetry ? (
        <Button
          aria-label={`Retry scoring (${remaining.toLocaleString()})`}
          className={fitActionClass}
          disabled={fitPending}
          size="toolbar"
          type="button"
          variant="outline"
          onClick={() => fitAction("retry_fit")}
          title={
            props.status.fitError ??
            "Continue scoring saved listings without reading sites again"
          }
        >
          {`Retry scoring (${remaining.toLocaleString()})`}
        </Button>
      ) : scorePending ? (
        <Button
          aria-label={`Score ${plural(remaining, "saved job")}`}
          className={fitActionClass}
          disabled={fitPending}
          size="toolbar"
          type="button"
          variant="outline"
          onClick={() => fitAction("retry_fit")}
          title="Score pending saved listings without reading job sites again"
        >
          Score {plural(remaining, "job")}
        </Button>
      ) : !running && fitting ? (
        <Button
          className={fitActionClass}
          disabled={fitPending}
          size="toolbar"
          type="button"
          variant="outline"
          onClick={() => fitAction("stop_search")}
        >
          Stop scoring
        </Button>
      ) : null}
      {canContinue ? (
        <Button
          className={cn("shrink-0", recoveryPadding)}
          disabled={dailyRunActive}
          pending={more.pending}
          size="toolbar"
          type="button"
          variant="outline"
          onClick={() => more.keepReading()}
          title={continueReadingTooltip(props.status, dailyRunActive)}
        >
          {running || failed || stoppedWithSites ? (
            <span>
              Continue<span className={continueDetail}> search</span>
            </span>
          ) : (
            `Continue reading ${plural(partial, "site")}`
          )}
        </Button>
      ) : null}
      {props.status.search !== null ? (
        <SiteResults
          compact={crowded}
          revision={props.status.sourceRevision}
          searchId={props.status.search.id}
          showFailures={failed}
        />
      ) : null}
      {/* Always keep Manage sites visible so failed-site recovery stays one
          click away at 1280×720 as well as 1050×760 and 1440px (D3, C4). */}
      {!props.noSites ? <ManageSitesLink /> : null}
    </div>
  );
}
