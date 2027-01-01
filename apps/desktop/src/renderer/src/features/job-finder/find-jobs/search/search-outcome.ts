import { type JobSearchStatus } from "@nestor/contracts";
import { describeDay, plural } from "../../lists";
import { stoppedSearch } from "../../shared/notices/paused-search";
import { formatFindJobsTime } from "../find-jobs-time";
import type { searchRecovery } from "./search-recovery";
import type { SearchStatusProps } from "./search-status-props";
import type { searchStatusPhase } from "../fit/use-fit-status-actions";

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
function lastSearchLines(status: JobSearchStatus): string[] {
  const full = lastSearchLine(status);
  const search = status.search;
  if (!full || !search) return [];
  const { failed, needsYou, partial } = status.progress ?? {};
  // What was found stays beside the problem while there is room for both.
  const withFound = (problem: string) =>
    search.added
      ? [`${plural(search.added, "new job")} · ${problem}`, problem]
      : [problem];
  if (failed) {
    // A stopped or failed search can also have a specific unread-site count.
    return [
      full,
      ...withFound(`${plural(failed, "site")} could not be read.`),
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
      ...withFound(
        `${plural(needsYou, "site")} ${needsYou === 1 ? "needs" : "need"} you.`,
      ),
      `${needsYou.toLocaleString()} need you`,
    ];
  }
  if (partial) {
    return [
      full,
      ...withFound(
        `${partial.toLocaleString()} more ${partial === 1 ? "site" : "sites"} to read.`,
      ),
      `${partial.toLocaleString()} left`,
    ];
  }
  const when = describeDay(search.finishedAt ?? search.startedAt) ?? "";
  const short = `Last search ${when}: ${compactSearchCounts(search)}.`;
  return [...new Set([full, short, `Searched ${when}.`])];
}

function lastSearchLine(status: JobSearchStatus): string | null {
  const search = status.search;
  if (!search || search.state === "running") return null;
  const when = formatFindJobsTime(search.finishedAt ?? search.startedAt);
  const pending = stoppedSearch(status);
  const stopped = search.state === "stopped";
  const partialCount = status.progress?.partial ?? 0;
  const partial = partialCount > 0;
  const problems = describeSearchProblems(status, search.sourcesTotal);
  const facts = searchOutcomeFacts({
    search,
    problems,
    pending,
    partialCount,
    stopped,
    partial,
  });
  // The merge counter includes jobs already saved before this search as
  // well as repeat sightings of jobs added during it.
  const merges = search.merged
    ? ` Merged ${plural(search.merged, "duplicate sighting")}.`
    : "";
  const label = `${stopped ? "Search stopped" : "Last search"}${when ? ` ${when}` : ""}`;
  return `${label}${facts.length ? ": " + facts.join(" · ") : ""}.${merges}`;
}
export function describeFitStatusNote(input: {
  phase: ReturnType<typeof searchStatusPhase>;
}) {
  const {
    running,
    remaining,
    rechecking,
    deferred,
    waitingOnApply,
    fitting,
    scoreRetry,
    needsSetup,
    scorePending,
    scoreDeferred,
  } = input.phase;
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
  return { fitNote };
}
export function describeIdleSearch(input: {
  props: SearchStatusProps;
  phase: ReturnType<typeof searchStatusPhase>;
  recovery: ReturnType<typeof searchRecovery>;
  note: ReturnType<typeof describeFitStatusNote>;
}) {
  const { props } = input;
  const { partial, deferred, needsSetup } = input.phase;
  const { failed } = input.recovery;
  const { fitNote } = input.note;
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
  const summaryHint =
    deferred > 0 && props.status.search?.alreadySaved
      ? `${idle[0]} “Already saved” counts jobs seen again in this search. Earlier scores cover open jobs in Found across all searches.`
      : idle[0];
  return { lines, idle, summaryHint };
}
export function describeFitProgress(input: {
  props: SearchStatusProps;
  phase: ReturnType<typeof searchStatusPhase>;
}) {
  const { props } = input;
  const { remaining, passScored, fitActive, progress } = input.phase;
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
  return { progressParts, standaloneStatus, standaloneCandidates };
}

function describeSearchProblems(status: JobSearchStatus, total: number) {
  const failed = status.progress?.failed ?? 0;
  const needsYou = status.progress?.needsYou ?? 0;
  return [
    ...(failed > 0
      ? [`${failed} of ${plural(total, "site")} could not be read`]
      : []),
    ...(needsYou > 0
      ? [`${plural(needsYou, "site")} ${needsYou === 1 ? "needs" : "need"} you`]
      : []),
  ].join("; ");
}
function searchOutcomeFacts(input: {
  search: NonNullable<JobSearchStatus["search"]>;
  problems: string;
  pending: ReturnType<typeof stoppedSearch>;
  partialCount: number;
  stopped: boolean;
  partial: boolean;
}) {
  const { search, problems, pending, partialCount, stopped, partial } = input;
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
    facts.push(
      `${partialCount.toLocaleString()} more ${partialCount === 1 ? "site" : "sites"} to read`,
    );
  if (search.state === "failed" && !problems) {
    facts.push(
      `stopped with a problem${search.error ? `: ${search.error}` : ""}`,
    );
  }
  if (!facts.length && !stopped)
    facts.push(partial ? "more to read" : "nothing new");
  return facts;
}
