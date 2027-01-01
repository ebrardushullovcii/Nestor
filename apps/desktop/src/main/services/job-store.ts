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
} from "./job-finder/reset/reset-intent-marker";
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

const SAME_POSTINGS_MERGE_META_KEY = "same_postings_merged_stamp";
const SAME_POSTINGS_MERGE_VERSION = "v1";

function computeSamePostingsStamp(opened: JobStore): string {
  const row = opened
    .sql(
      `SELECT
        (SELECT COALESCE(MAX(id), 0) FROM jobs) || ':' ||
        (SELECT COUNT(*) FROM jobs) || ':' ||
        (SELECT COUNT(*) FROM job_sightings) || ':' ||
        (SELECT COALESCE(MAX(id), 0) FROM applications) || ':' ||
        (SELECT COUNT(*) FROM applications) || ':' ||
        (SELECT COUNT(*) FROM send_outcomes) AS fp`,
    )
    .get() as { fp: string } | undefined;
  return `${SAME_POSTINGS_MERGE_VERSION}:${row?.fp ?? ""}`;
}

/**
 * Joins legacy cross-board duplicate postings once per store session off the
 * window-creation critical path (before background Search/Apply start),
 * skipping the full-catalog scan when nothing changed since the last persisted
 * merge stamp. Keeps SQLite's warm page cache intact instead of evicting it
 * immediately before user activity.
 */
export async function ensureSamePostingsMerged(): Promise<void> {
  if (samePostingsMerged) return;
  const opened = getJobStore();
  samePostingsMerged = true;
  const currentStamp = computeSamePostingsStamp(opened);
  const savedStamp = (
    opened
      .sql("SELECT value FROM job_store_maintenance_meta WHERE key = ?")
      .get(SAME_POSTINGS_MERGE_META_KEY) as { value: string } | undefined
  )?.value;
  if (savedStamp === currentStamp) return;
  // A few milliseconds at a time: in one go it held the whole app still for
  // up to three seconds on a large list.
  const joined = await opened.mergeSamePostingsInSlices().catch((error) => {
    // Something else changed the same jobs between two slices.
    console.warn("[Job store] joining same postings again in one go", error);
    return opened.db.isOpen ? opened.mergeSamePostings() : null;
  });
  // Closed part-way: the stamp stays old, so the next start does it again.
  if (!joined) return;
  if (
    joined.untangled.length ||
    joined.merged.length ||
    joined.keptApart.length
  )
    console.info("[Job store] joined same postings", JSON.stringify(joined));
  const postMergeStamp = computeSamePostingsStamp(opened);
  opened.transaction(() => {
    opened
      .sql(
        "INSERT OR REPLACE INTO job_store_maintenance_meta (key, value) VALUES (?, ?)",
      )
      .run(SAME_POSTINGS_MERGE_META_KEY, postMergeStamp);
  });
}

export function closeJobStore(): void {
  detachAiUsageSink();
  store?.close();
  store = null;
  samePostingsMerged = false;
}
