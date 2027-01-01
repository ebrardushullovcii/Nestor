import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ApplicationRow,
  CheckUncertainSendResult,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { expectedApplicationSiteTarget } from "../queue/site-queue-scheduling";

type CreateDueApplicationReceiptCheckInput = {
  scheduleReceiptCheckWake: (nextCheckAt: number | null) => void;
  applications: ApplicationStore;
  occupiedSiteKeys: () => Set<string>;
  active: Map<number, AbortController>;
  checkingUncertain: Map<number, Promise<CheckUncertainSendResult>>;
  jobs: JobStore;
  browser: BrowserSessionRuntime;
};

export function createDueApplicationReceiptCheck({
  scheduleReceiptCheckWake,
  applications,
  occupiedSiteKeys,
  active,
  checkingUncertain,
  jobs,
  browser,
}: CreateDueApplicationReceiptCheckInput) {
  /** A receipt check uses a browser slot, but never claims another Apply attempt. */
  function nextReceiptCheck(): ApplicationRow | null {
    const now = Date.now();
    scheduleReceiptCheckWake(applications.nextPendingReceiptCheckAt(now));
    if (!applications.hasDueReceiptCheck(now)) return null;
    const occupied = occupiedSiteKeys();
    for (const row of applications.pendingReceiptChecks({ dueAt: now })) {
      if (active.has(row.id) || checkingUncertain.has(row.id)) continue;
      const target = expectedApplicationSiteTarget(
        row,
        jobs.getJob(row.jobId),
        applications,
      );
      if (occupied.has(target.siteKey)) continue;
      if (
        target.url &&
        (browser.applicationSitePausedUntil?.(target.url) ?? 0) > now
      )
        continue;
      return row;
    }
    return null;
  }
  return { nextReceiptCheck };
}
