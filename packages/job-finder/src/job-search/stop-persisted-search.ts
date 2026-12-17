import type { JobSearchRecord } from "@nestor/contracts";
import { createSearchSourcesStore, type JobStore } from "@nestor/db/job-store";
import { sourceWork } from "./source-work";

/**
 * Marks unfinished source rows of `searchId` as `stopped` while preserving the
 * durable source, listing, page, and navigation queues so "Continue unfinished
 * sites" can resume remaining work later.
 */
export function markStoppedSearchSources(
  store: JobStore,
  resultRows: ReturnType<typeof createSearchSourcesStore>,
  searchId: string,
): void {
  store.transaction(() => {
    for (const { target, full } of resultRows.pending(searchId)) {
      if (!resultRows.get(searchId, target.id)) {
        resultRows.put(searchId, {
          ...sourceWork(target, full).row,
          state: "stopped",
          phase: null,
          message:
            "Stopped with 0 listing cards collected. Saved results are kept; Continue unfinished sites resumes remaining work.",
        });
      }
    }
    let after = 0;
    for (;;) {
      const page = resultRows.list({
        searchId,
        text: "",
        state: null,
        after,
        limit: 100,
      });
      for (const row of page.rows) {
        if (row.state === "waiting" || row.state === "searching") {
          resultRows.put(searchId, {
            ...row,
            state: "stopped",
            phase: null,
            message: `Stopped with ${row.cards} listing cards collected. Saved results are kept; Continue unfinished sites resumes remaining work.`,
          });
        }
      }
      if (page.nextCursor === null) break;
      after = page.nextCursor;
    }
  });
}

/**
 * Persists a Stop against an interrupted `running` search before a runner has
 * booted (or while one is starting), keeping durable queues intact.
 */
export function stopPersistedRunningSearch(
  store: JobStore,
): JobSearchRecord | null {
  const latest = store.searches.latest();
  if (latest?.state !== "running") return null;
  const resultRows = createSearchSourcesStore(store);
  return store.transaction(() => {
    const current = store.searches.get(latest.id);
    if (current?.state !== "running") return null;
    markStoppedSearchSources(store, resultRows, current.id);
    return store.searches.finish(current.id, "stopped", null) ?? current;
  });
}
