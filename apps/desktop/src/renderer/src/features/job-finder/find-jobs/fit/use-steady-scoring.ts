import type { JobSearchStatus } from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

/** Longer than the wait between two batches, short enough to stay true. */
const BETWEEN_BATCHES_MS = 1_500;

/**
 * Jobs with an earlier score are scored again a few at a time as they come
 * into view, and each batch can bring up the next. The runner is idle for a
 * moment in between. Without this, the scoring line, its bar and its button
 * would leave and return with every batch, under the pointer.
 */
export function useSteadyScoring<Status extends JobSearchStatus>(
  status: Status,
) {
  const [batch, setBatch] = useState<JobSearchStatus | null>(null);
  const stopped = useRef(false);
  const searching = status.search?.state === "running";
  const scoring = status.fitRunning === true && !searching;
  const moreMayFollow =
    status.fitRunning === false &&
    !searching &&
    !status.fitError &&
    !status.fitWaitingOnApply &&
    (status.fitDeferred ?? 0) + (status.fitChecking ?? 0) > 0;
  useEffect(() => {
    if (scoring && !stopped.current) setBatch(status);
  }, [scoring, status]);
  useEffect(() => {
    if (scoring) return undefined;
    stopped.current = false;
    const timer = setTimeout(
      () => setBatch(null),
      moreMayFollow ? BETWEEN_BATCHES_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [scoring, moreMayFollow]);
  /** The person pressed Stop: show the runner's own word at once. */
  const release = useCallback(() => {
    stopped.current = true;
    setBatch(null);
  }, []);
  const steady: Status =
    batch && moreMayFollow
      ? {
          ...status,
          fitRunning: true,
          fitChecking: batch.fitChecking,
          fitRechecking: batch.fitRechecking,
          fitPassScored: batch.fitPassScored,
        }
      : status;
  return { status: steady, release };
}
