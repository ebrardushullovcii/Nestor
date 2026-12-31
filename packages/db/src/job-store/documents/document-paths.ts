import type { JobStore } from "../shared/store";
import { profileDataDirectory } from "./profile-folder";

import { createRebasePathBatchContext } from "./file-checks";

import {
  rebasedResumeStores,
  rebasedArtifactStores,
  rebasedProfileStores,
  rebasedProfileHistoryStores,
  readRebasedDataDir,
  writeRebasedDataDir,
} from "./rebase-progress";
import { rebaseResumeTablePaths } from "./rebase-resume-rows";
import { rebaseApplicationResumeArtifacts } from "./rebase-application-rows";
import {
  rebaseProfileResumeSource,
  rebaseProfileHistoryPaths,
} from "./rebase-profile-rows";

/**
 * Re-homes every stored document path across all Job Finder SQLite tables into
 * the active profile folder. Idempotent and guarded per `JobStore` instance
 * and persisted `userDataDir` stamp so unchanged launches skip full-table JSON
 * scans while relocated profiles rebase automatically.
 */
export function rebaseStoredDocumentPaths(store: JobStore): void {
  const dataDir = profileDataDirectory(store);
  if (!dataDir) return;
  if (readRebasedDataDir(store) === dataDir) {
    rebasedResumeStores.add(store);
    rebasedArtifactStores.add(store);
    rebasedProfileStores.add(store);
    rebasedProfileHistoryStores.add(store);
    return;
  }
  // A standalone reader may already have attempted one table. Only this
  // shared batch can certify that every table finished without I/O errors.
  const batch = createRebasePathBatchContext(dataDir);
  // Each helper opens a write transaction only when it actually has rows to
  // update, avoiding unnecessary write locks/fsyncs on steady-state opens.
  rebaseResumeTablePaths(store, batch);
  rebaseApplicationResumeArtifacts(store, batch);
  rebaseProfileResumeSource(store, batch);
  rebaseProfileHistoryPaths(store, batch);
  if (batch.incomplete) {
    rebasedResumeStores.delete(store);
    rebasedArtifactStores.delete(store);
    rebasedProfileStores.delete(store);
    rebasedProfileHistoryStores.delete(store);
    return;
  }
  writeRebasedDataDir(store, dataDir);
}
