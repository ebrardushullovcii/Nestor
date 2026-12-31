import type { JobStore } from "../shared/store";

export const rebasedResumeStores = new WeakSet<JobStore>();

export const rebasedArtifactStores = new WeakSet<JobStore>();

export const rebasedProfileStores = new WeakSet<JobStore>();

export const rebasedProfileHistoryStores = new WeakSet<JobStore>();

const REBASED_DATA_DIR_META_KEY = "rebased_data_dir";

export function readRebasedDataDir(store: JobStore): string | null {
  try {
    const row = store
      .sql("SELECT value FROM job_store_maintenance_meta WHERE key = ?")
      .get(REBASED_DATA_DIR_META_KEY) as { value: string } | undefined;
    return row?.value ?? null;
  } catch {
    return null;
  }
}

export function writeRebasedDataDir(store: JobStore, dataDir: string): void {
  try {
    store.transaction(() => {
      store
        .sql(
          "INSERT OR REPLACE INTO job_store_maintenance_meta (key, value) VALUES (?, ?)",
        )
        .run(REBASED_DATA_DIR_META_KEY, dataDir);
    });
  } catch {
    // Non-fatal if metadata table is unavailable in an isolated unit fixture.
  }
}
