import {
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  type JobSearchStatus,
} from "@nestor/contracts";
import { CircleStop, Sparkles } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { cn } from "@renderer/lib/cn";
import type { useNavigate } from "react-router-dom";
import { plural } from "../../lists";
import { JOB_FINDER_SETTINGS_AI_HREF } from "../../shared/navigation/job-finder-route-hrefs";
import { ActionMenu } from "../../shared/tools/action-menu";
import { stoppedSearch } from "../../shared/notices/paused-search";
import { sitesSettled } from "./search-running-progress";
import type { SearchStatusProps } from "./search-status-props";
import type { useKeepReading } from "./site-results";
import type {
  searchStatusPhase,
  useFitStatusActions,
  useSearchDailyActivity,
} from "../fit/use-fit-status-actions";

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
  const recoveryPadding = cn(needsSetup && "@max-[42rem]/search-status:px-1.5");
  // Keep "Retry scoring (N)" unambiguous beside failed-site counts (T4, D3):
  // only trim "search" off "Continue search" when Set up AI also competes for space.
  const continueDetail = cn(needsSetup && "@max-[46rem]/search-status:sr-only");
  const fitActionClass = cn(FIT_ACTION_CLASS, recoveryPadding);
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
/** The one thing the person can do about scoring now, if anything. */
function fitRecoveryAction(input: {
  props: SearchStatusProps;
  phase: ReturnType<typeof searchStatusPhase>;
}) {
  const { running, remaining, fitting, scoreRetry, scorePending } = input.phase;
  if (scoreRetry)
    return {
      command: "retry_fit" as const,
      label: `Retry scoring (${remaining.toLocaleString()})`,
      name: `Retry scoring (${remaining.toLocaleString()})`,
      title:
        input.props.status.fitError ??
        "Continue scoring saved listings without reading sites again",
    };
  if (scorePending)
    return {
      command: "retry_fit" as const,
      label: `Score ${plural(remaining, "job")}`,
      name: `Score ${plural(remaining, "saved job")}`,
      title: "Score pending saved listings without reading job sites again",
    };
  if (!running && fitting)
    return {
      command: "stop_search" as const,
      label: "Stop scoring",
      name: "Stop scoring",
      title: "Stop scoring the saved jobs",
    };
  return null;
}
/** Beside "Continue search", the scoring action waits in this menu. */
export function renderFitRecoveryMenu(input: {
  props: SearchStatusProps;
  fit: ReturnType<typeof useFitStatusActions>;
  phase: ReturnType<typeof searchStatusPhase>;
  recovery: ReturnType<typeof searchRecovery>;
}) {
  const action = fitRecoveryAction(input);
  if (!action || !input.recovery.crowded) return null;
  return (
    <ActionMenu
      label="More search actions"
      width={232}
      actions={[
        {
          label: action.label,
          title: action.title,
          icon: action.command === "stop_search" ? CircleStop : Sparkles,
          disabled: input.fit.fitPending,
          onSelect: () => input.fit.fitAction(action.command),
          restoreFocus: true,
        },
      ]}
    />
  );
}
export function renderFitRecovery(input: {
  navigate: ReturnType<typeof useNavigate>;
  props: SearchStatusProps;
  fit: ReturnType<typeof useFitStatusActions>;
  phase: ReturnType<typeof searchStatusPhase>;
  recovery: ReturnType<typeof searchRecovery>;
}) {
  const { navigate } = input;
  const { fitPending, fitAction } = input.fit;
  const { needsSetup } = input.phase;
  const { recoveryPadding, fitActionClass, crowded } = input.recovery;
  const action = fitRecoveryAction(input);
  return (
    <>
      {needsSetup ? (
        <Button
          className={cn("shrink-0", recoveryPadding)}
          type="button"
          size="toolbar"
          variant="ghost"
          onClick={() => void navigate(JOB_FINDER_SETTINGS_AI_HREF)}
          title={AI_MODEL_NOT_CONFIGURED_MESSAGE}
        >
          Set up AI
        </Button>
      ) : null}
      {action && !crowded ? (
        <Button
          aria-label={action.name}
          className={fitActionClass}
          disabled={fitPending}
          size="toolbar"
          type="button"
          variant="ghost"
          onClick={() => fitAction(action.command)}
          title={action.title}
        >
          {action.label}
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
      variant="soft"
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
