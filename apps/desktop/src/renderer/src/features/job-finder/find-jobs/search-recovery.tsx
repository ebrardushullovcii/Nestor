import {
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  type JobSearchStatus,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import type { useNavigate } from "react-router-dom";
import { plural } from "../lists";
import { JOB_FINDER_SETTINGS_AI_HREF } from "../shared/job-finder-route-hrefs";
import { stoppedSearch } from "../shared/paused-search";
import { sitesSettled } from "./search-running-progress";
import type { SearchStatusProps } from "./search-status-props";
import type { useKeepReading } from "./site-results";
import type {
  searchStatusPhase,
  useFitStatusActions,
  useSearchDailyActivity,
} from "./use-fit-status-actions";

function continueReadingTooltip(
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
    const moreCount = Math.max(0, total - Math.min(unfinishedNames.length, 5));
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
 * The status line's one fit action (Score, Re-score, Retry scoring, Stop
 * scoring) keeps one width, so a fit pass flipping between running and idle
 * never shifts the line beside it.
 */
const FIT_ACTION_CLASS = "shrink-0 min-w-32";
export function searchRecovery(input: {
  props: SearchStatusProps;
  phase: ReturnType<typeof searchStatusPhase>;
}) {
  const { props } = input;
  const {
    partial,
    running,
    stoppedWithSites,
    fitting,
    scoreRetry,
    needsSetup,
    scorePending,
  } = input.phase;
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
  const continueDetail = cn(needsSetup && "@max-[46rem]/search-status:sr-only");
  const fitActionClass = cn(
    FIT_ACTION_CLASS,
    crowded && "@max-[45rem]/search-status:min-w-0",
    recoveryPadding,
  );
  return {
    failedCount,
    failed,
    hasFitAction,
    canContinue,
    crowded,
    recoveryPadding,
    continueDetail,
    fitActionClass,
  };
}
export function renderFitRecovery(input: {
  navigate: ReturnType<typeof useNavigate>;
  props: SearchStatusProps;
  fit: ReturnType<typeof useFitStatusActions>;
  phase: ReturnType<typeof searchStatusPhase>;
  recovery: ReturnType<typeof searchRecovery>;
}) {
  const { navigate, props } = input;
  const { fitPending, fitAction } = input.fit;
  const { running, remaining, fitting, scoreRetry, needsSetup, scorePending } =
    input.phase;
  const { recoveryPadding, fitActionClass } = input.recovery;
  return (
    <>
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
    </>
  );
}
export function renderReadMore(input: {
  more: ReturnType<typeof useKeepReading>;
  props: SearchStatusProps;
  daily: ReturnType<typeof useSearchDailyActivity>;
  phase: ReturnType<typeof searchStatusPhase>;
  recovery: ReturnType<typeof searchRecovery>;
}) {
  const { more, props } = input;
  const { dailyRunActive } = input.daily;
  const { partial, running, stoppedWithSites } = input.phase;
  const { failed, canContinue, recoveryPadding, continueDetail } =
    input.recovery;
  return canContinue ? (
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
  ) : null;
}
