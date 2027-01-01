import { type JobSearchStatus } from "@nestor/contracts";
import { ProgressBar } from "@renderer/components/ui/progress-bar";
import { plural } from "../../lists";
import type { SearchPanelProps } from "./search-choices";
import type { useSearchChoices } from "./search-choices";

export function sitesSettled(
  search: NonNullable<JobSearchStatus["search"]>,
): boolean {
  return search.sourcesTotal > 0 && search.sourcesDone === search.sourcesTotal;
}

/**
 * A running search in plain words: "Reading 3 of 5 sites · 4 new jobs". The
 * reader's machinery (HTTP and browser queues) stays in the site report.
 */
export function runningLine(status: JobSearchStatus): {
  text: string;
  detail: string | undefined;
  percent: number | null;
} {
  const search = status.search!;
  const pause = pausedProgress(status);
  if (pause) return pause;
  const checkingFit = sitesSettled(search);
  const fitRemaining = status.fitChecking ?? 0;
  const needsYou = status.progress?.needsYou ?? 0;
  const failed = status.progress?.failed ?? 0;
  const unfinished = failed + (status.progress?.partial ?? 0);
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
    ...sitesNeedingAttention(needsYou),
  ];
  const { detail, percent } = runningProgress(
    status,
    search,
    checkingFit,
    fitRemaining,
  );
  return {
    text: parts.join(" · "),
    detail,
    percent,
  };
}

function pausedProgress(status: JobSearchStatus) {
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
  return null;
}
function runningProgress(
  status: JobSearchStatus,
  search: NonNullable<JobSearchStatus["search"]>,
  checkingFit: boolean,
  fitRemaining: number,
) {
  const fitActive = status.progress?.fitActive ?? 0;
  const fitQueued = status.progress?.fitQueued ?? 0;
  const working = status.sources.filter((s) => s.state === "searching");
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

  return { detail, percent };
}
export function renderSearchProgress(input: {
  props: SearchPanelProps;
  choices: ReturnType<typeof useSearchChoices>;
}) {
  const { props } = input;
  const { running } = input.choices;
  const standaloneFitting = !running && props.status.fitRunning === true;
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
  return progress ? (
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
  ) : null;
}

function sitesNeedingAttention(count: number) {
  return count > 0
    ? [`${plural(count, "site")} ${count === 1 ? "needs" : "need"} you`]
    : [];
}
