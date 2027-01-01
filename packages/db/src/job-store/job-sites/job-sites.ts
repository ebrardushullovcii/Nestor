import { createRowUndo } from "../shared/row-undo";
import type { JobStore } from "../shared/store";
import { createSiteReads } from "./profiles/job-site-reads";
import { createSiteProfiles } from "./profiles/site-profiles";
import { type LastSiteChange, createSiteWrites } from "./profiles/job-site-writes";
import { createSiteBatches } from "./search/site-batches";

export function createJobSitesStore(store: JobStore) {
  const undo = createRowUndo(store, {
    journal: "job_site_undo",
    cause: "sites",
  });
  const lastChange: LastSiteChange = {
    current: { undoId: null, undoCount: 0 },
  };
  const changed = () =>
    store.notify({ cause: "sites", stages: [], ids: [], searchId: null });
  const { get, siteIndex, ...reads } = createSiteReads(store);
  return {
    takeUndo() {
      const value = lastChange.current;
      lastChange.current = { undoId: null, undoCount: 0 };
      return value;
    },

    undo: (undoId: number) => undo.undo(undoId),
    get,
    ...reads,
    ...createSiteProfiles(store, { changed, get }),
    ...createSiteWrites(store, { undo, lastChange, changed, get }),
    ...createSiteBatches(store, { undo, siteIndex, lastChange, changed }),
  };
}

export type JobSitesStore = ReturnType<typeof createJobSitesStore>;
