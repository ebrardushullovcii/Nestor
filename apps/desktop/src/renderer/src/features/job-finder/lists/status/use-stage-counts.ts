import type { JobChange, JobStageCounts } from "@nestor/contracts";
import { useEffect, useState } from "react";

import { createCoalescedRead } from "../../shared/coalesced-read";

const STAGE_COUNTS_COALESCE_MS = 150;

const IMMEDIATE_STAGE_COUNT_CAUSES: ReadonlySet<JobChange["cause"]> = new Set([
  "move",
  "undo",
  "stage",
  "settings",
]);

/** Scoring changes job rows, but never moves them between stages. */
export function affectsStageCounts(change: JobChange): boolean {
  return (
    change.stages.length > 0 &&
    change.cause !== "fit" &&
    change.cause !== "application_fit"
  );
}

function sameStageCounts(
  left: JobStageCounts | null,
  right: JobStageCounts,
): boolean {
  if (left === right) return true;
  if (!left) return false;
  return (
    left.found === right.found &&
    left.hidden === right.hidden &&
    left.shortlisted === right.shortlisted &&
    left.shortlistedToReview === right.shortlistedToReview &&
    left.resume === right.resume &&
    left.applied === right.applied &&
    left.sentInAll === right.sentInAll &&
    left.scheduleThisWeek === right.scheduleThisWeek
  );
}

/** How many jobs sit in each stage of the job store, kept current. */
export function useStageCounts(enabled = true): JobStageCounts | null {
  const [counts, setCounts] = useState<JobStageCounts | null>(null);
  useEffect(() => {
    if (!enabled) {
      setCounts(null);
      return;
    }
    let live = true;
    const counting = createCoalescedRead(async () => {
      try {
        const next = await window.nestor.jobs.run("stage_counts", {});
        if (live) {
          setCounts((current) =>
            sameStageCounts(current, next) ? current : next,
          );
        }
      } catch {
        // Keep the last known counts until the next change.
      }
    }, STAGE_COUNTS_COALESCE_MS);
    counting.now();
    const unsubscribe = window.nestor.jobs.onChange((change) => {
      if (!affectsStageCounts(change) && change.cause !== "settings") return;
      if (IMMEDIATE_STAGE_COUNT_CAUSES.has(change.cause)) counting.now();
      else counting.soon();
    });
    return () => {
      live = false;
      counting.stop();
      unsubscribe();
    };
  }, [enabled]);
  return counts;
}
