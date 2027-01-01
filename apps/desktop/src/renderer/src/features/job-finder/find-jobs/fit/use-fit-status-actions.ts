import {
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  type DailyRunState,
} from "@nestor/contracts";
import { useEffect, useState } from "react";
import { stoppedSearch } from "../../shared/notices/paused-search";
import { runningLine } from "../search/search-running-progress";
import type { SearchStatusProps } from "../search/search-status-props";

export function useSearchDailyActivity() {
  const dailyBridge = window.nestor?.dailyRun;
  const [dailyRunActive, setDailyRunActive] = useState(false);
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
  return { dailyRunActive };
}
export function searchStatusPhase(input: { props: SearchStatusProps }) {
  const { props } = input;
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
  const fitIdle = !running && !fitting;
  const scoreRetry = fitIdle && remaining > 0 && Boolean(props.status.fitError);
  const needsSetup =
    scoreRetry && props.status.fitError === AI_MODEL_NOT_CONFIGURED_MESSAGE;
  const scorePending =
    fitIdle && remaining > 0 && !props.status.fitError && !waitingOnApply;
  const scoreDeferred = fitIdle && remaining === 0 && deferred > 0;
  return {
    partial,
    running,
    stoppedWithSites,
    remaining,
    rechecking,
    deferred,
    waitingOnApply,
    passScored,
    fitActive,
    fitting,
    progress,
    scoreRetry,
    needsSetup,
    scorePending,
    scoreDeferred,
  };
}
export function useFitStatusActions(input: {
  phase: ReturnType<typeof searchStatusPhase>;
  onStopScoring?: SearchStatusProps["onStopScoring"];
}) {
  const { running, fitting } = input.phase;
  const [fitPending, setFitPending] = useState(false);
  const [fitError, setFitError] = useState<string | null>(null);
  const fitAction = (command: "retry_fit" | "stop_search") => {
    setFitPending(true);
    setFitError(null);
    if (command === "stop_search") input.onStopScoring?.();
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
  return { fitPending, fitError, setFitError, fitAction };
}
