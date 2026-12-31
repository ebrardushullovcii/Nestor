import { normalizeEmployerKey } from "@nestor/contracts";
import { invalidateEmployerFits } from "../fit/employer-fits";
import type { JobStore } from "../shared/store";

/** What a change to the tracker tells the rest of the app. */
export function createTrackerNotices(store: JobStore) {
  const { sql } = store;

  const changed = (ids: number[] | null) =>
    store.notify({
      cause: "tracker",
      stages: ["resume", "applied"],
      ids: ids && ids.length <= 200 ? ids : null,
      searchId: null,
    });

  const invalidateEmployerFitsForJobs = (jobIds: readonly number[]) => {
    if (!jobIds.length) return;
    const rows = sql(
      "SELECT DISTINCT company FROM jobs WHERE id IN (SELECT value FROM json_each(?))",
    ).all(JSON.stringify([...new Set(jobIds)])) as { company: string }[];
    const seen = new Set<string>();
    for (const { company } of rows) {
      const key = normalizeEmployerKey(company);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      invalidateEmployerFits(store, company, null);
    }
  };

  return { changed, invalidateEmployerFitsForJobs };
}
