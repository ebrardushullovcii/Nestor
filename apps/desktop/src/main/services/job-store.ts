import {
  createJobSitesStore,
  openJobStore,
  resetJobStore,
  type JobStore,
} from "@nestor/db/job-store";
import { app } from "electron";
import path from "node:path";

import { resolveDesktopUserDataDirectory } from "../setup/user-data-directory";
import {
  readPendingResetIntentSync,
  recordStartupResetRecoveryFact,
} from "./job-finder/reset-intent-marker";
import { attachAiUsageSink, detachAiUsageSink } from "./ai-usage-sink";

let store: JobStore | null = null;
let samePostingsMerged = false;

export function getJobStoreFilePath(): string {
  return path.join(resolveDesktopUserDataDirectory(app), "job-finder.sqlite");
}

/** The Job Finder store, opened on first use. Main process only. */
export function getJobStore(): JobStore {
  if (store) return store;
  const pending = readPendingResetIntentSync();
  const opened = openJobStore(getJobStoreFilePath(), {
    ...(pending.status === "none"
      ? {
          legacyWorkspacePath: path.join(
            resolveDesktopUserDataDirectory(app),
            "job-finder-workspace.sqlite",
          ),
        }
      : {}),
  });
  // A confirmed reset that stopped part way finishes clearing the store
  // before any screen reads it; the workspace's own recovery handles the
  // rest. A marker that can't be read clears nothing: the person is told the
  // reset didn't finish and can start it again.
  if (pending.status === "readable") {
    try {
      resetJobStore(opened);
    } catch (error) {
      // Not kept: the next use tries again, and the marker stays.
      opened.close();
      throw error;
    }
  }
  createJobSitesStore(opened).interruptSiteProfiles();
  store = opened;
  samePostingsMerged = false;
  attachAiUsageSink(opened);
  if (pending.status === "unreadable")
    recordStartupResetRecoveryFact({
      status: "degraded",
      reason: "marker_unreadable",
      quarantinedFileName: null,
    });
  return store;
}

/**
 * Joins legacy cross-board duplicate postings once per store session off the
 * window-creation critical path (before background Search/Apply start), then
 * hands any scanned pages back to SQLite so idle working set stays small.
 */
export function ensureSamePostingsMerged(): void {
  if (samePostingsMerged) return;
  const opened = getJobStore();
  samePostingsMerged = true;
  const joined = opened.mergeSamePostings();
  if (
    joined.untangled.length ||
    joined.merged.length ||
    joined.keptApart.length
  )
    console.info("[Job store] joined same postings", JSON.stringify(joined));
  opened.releaseMemory();
}

export function closeJobStore(): void {
  detachAiUsageSink();
  store?.close();
  store = null;
  samePostingsMerged = false;
}
