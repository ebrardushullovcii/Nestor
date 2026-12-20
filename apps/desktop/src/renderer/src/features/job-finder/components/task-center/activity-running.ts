import type { ActivityFeed } from "@nestor/contracts";
import { NESTOR_REQUEST_REJECTED_MESSAGE } from "@nestor/contracts";
import { effectiveApplicationWorkState } from "../../lib/application-work-state";

/**
 * How many rows the Activity panel lists under Running now, by the same
 * rules `toActivityItems` uses, without loading the panel's code.
 *
 * The feed's own `running` total counts store rows by their raw state: an
 * application whose row is still `running` but shows as skipped, blocked or
 * stopped (a disposition or a declined form), or a receipt check held while
 * offline, so the header badge read "1" over a panel saying "Nothing is
 * running". The badge counts exactly what the panel shows.
 */
export function listedRunningCount(
  feed: ActivityFeed | null,
  offline = false,
): number {
  if (!feed) return 0;
  let count = 0;
  for (const search of feed.searches)
    if (
      search.state === "running" &&
      !search.aiAccessPaused &&
      search.error !== NESTOR_REQUEST_REJECTED_MESSAGE
    )
      count++;
  for (const resume of feed.resumes) if (resume.state === "writing") count++;
  for (const application of feed.applications) {
    if (application.state === "needs_you") continue;
    if (application.receiptCheckPending) {
      if (application.receiptCheckRunning && !offline) count++;
      continue;
    }
    const state = effectiveApplicationWorkState({
      state: application.state,
      error: application.error,
    });
    if (state === "running" || state === "submitting") count++;
  }
  return count;
}
