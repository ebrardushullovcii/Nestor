import type { ActivityFeed } from "@nestor/contracts";
import { NESTOR_REQUEST_REJECTED_MESSAGE } from "@nestor/contracts";

/**
 * How many rows the Activity panel lists under Running now, by the same
 * rules `toActivityItems` uses, without loading the panel's code.
 *
 * An application counts while a worker fills it in or sends it, and a send
 * check only while it runs (a check held offline waits), so the header badge
 * never reads "1" over a panel saying "Nothing is running". The badge counts
 * exactly what the panel shows.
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
  for (const { reason, receiptCheckRunning } of feed.applications) {
    if (reason === "checking_send") {
      if (receiptCheckRunning && !offline) count++;
    } else if (reason === "filling" || reason === "sending") count++;
  }
  return count;
}
