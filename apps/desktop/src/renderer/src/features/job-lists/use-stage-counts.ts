import type { JobChange, JobStageCounts } from "@nestor/contracts";
import { useEffect, useState } from "react";

/** Scoring changes job rows, but never moves them between stages. */
export function affectsStageCounts(change: JobChange): boolean {
  return (
    change.stages.length > 0 &&
    change.cause !== "fit" &&
    change.cause !== "application_fit"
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
    let loading = false;
    let pending = false;
    const load = async () => {
      if (loading) {
        pending = true;
        return;
      }
      loading = true;
      do {
        pending = false;
        try {
          const next = await window.nestor.jobs.run("stage_counts", {});
          if (live) setCounts(next);
        } catch {
          // Keep the last known counts until the next change.
        }
      } while (live && pending);
      loading = false;
    };
    void load();
    const unsubscribe = window.nestor.jobs.onChange((change) => {
      if (affectsStageCounts(change) || change.cause === "settings") void load();
    });
    return () => {
      live = false;
      unsubscribe();
    };
  }, [enabled]);
  return counts;
}
