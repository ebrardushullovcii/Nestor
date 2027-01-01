import { releaseFitCountsCache } from "./fit/fit-counts";
import { releaseBoardCheckTargetsCache } from "./job-sites/search/board-checks";
import { fitQueueStore } from "./jobs/fit/fit-queue-store";
import { foundJobsStore } from "./jobs/found/found-jobs-store";
import { jobFitStore } from "./jobs/fit/job-fit-store";
import { jobListStore } from "./jobs/list/job-list-store";
import { releaseReviewCache } from "./jobs/review/saved-job-review";
import { createSearches } from "./jobs/found/searches";
import { rebaseStoredDocumentPaths } from "./documents/document-paths";
import { importLegacyWorkspace } from "./schema/legacy-workspace/legacy-workspace";
import { closingOnFailure } from "./schema/open-database";
import { openStoreFile } from "./schema/open-store-file";
import { releaseApplicationJournal } from "./sends/records/application-detail-journal";
import { releaseSameUrlSendLedgerCache } from "./sends/ledger/posting-send-ledger";
import { bindMailboxReceiptsToSends } from "./sends/ledger/send-identity";
import { ensureSendRecords } from "./sends/records/send-records";
import { createChangeNotices } from "./shared/change-notices";
import type { Statements } from "./shared/statements";
import type { JobStore } from "./shared/store";

/** Lets go of what reads keep in memory; the next read warms it again. */
function releaseCaches(sql: Statements): void {
  releaseApplicationJournal(sql);
  releaseReviewCache(sql);
  releaseFitCountsCache(sql);
  releaseSameUrlSendLedgerCache(sql);
  releaseBoardCheckTargetsCache(sql);
}

/**
 * Opens the store at `filePath` (or `":memory:"`), adding what is missing and
 * keeping every row, and brings over an older workspace once.
 */
export function openJobStore(
  filePath: string,
  options: { legacyWorkspacePath?: string } = {},
): JobStore {
  const { db, sql, wasEmpty } = openStoreFile(filePath);
  // Search rows preserve interrupted work for the runner's durable recovery.
  const searches = closingOnFailure(db, () => createSearches(sql));
  const { transaction, notify, onChange, fitEvidenceRevision, clear } =
    createChangeNotices(db, sql);
  const context = { db, sql, transaction, notify };
  const store: JobStore = {
    ...context,
    onChange,
    searches,
    ...foundJobsStore(context),
    ...jobFitStore(context),
    ...fitQueueStore(context, fitEvidenceRevision),
    ...jobListStore(context),

    releaseMemory() {
      releaseCaches(sql);
      if (db.isOpen && !db.isTransaction) db.exec("PRAGMA shrink_memory");
    },

    close() {
      clear();
      releaseCaches(sql);
      if (db.isOpen) db.close();
    },
  };
  const inMemory = filePath === ":memory:";
  try {
    if (options.legacyWorkspacePath)
      importLegacyWorkspace(
        store,
        options.legacyWorkspacePath,
        openJobStore,
        inMemory ? undefined : filePath,
      );
    if (!inMemory && !wasEmpty) rebaseStoredDocumentPaths(store);
    // After the import, so the sends it brought are recorded too, and then
    // the mailbox results from before they named their send. Never the
    // reason a store fails to open: the next read of them tries again.
    try {
      ensureSendRecords(store);
      bindMailboxReceiptsToSends(store);
    } catch (error) {
      console.error(
        "[send records] sent applications were not recorded",
        error,
      );
    }
    return store;
  } catch (error) {
    store.close();
    throw error;
  }
}
