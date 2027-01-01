import { jobStageValues } from "@nestor/contracts";
import { markProofBankProvenanceBackfilled } from "./migrations/proof-bank-backfill";
import { JOB_STORE_SCHEMA } from "./schema";
import { createProfileStore } from "../profile/profile-store";
import { createPreferencesStore } from "../profile/preferences-store";
import {
  RESET_IN_PROGRESS_PAUSE,
  createActivityControlStore,
} from "../shared/activity-control";
import type { JobStore } from "../shared/store";
import { reopenUnreadReceiptMisses } from "./migrations/application-migrations";

/**
 * Reset everything: drops every table and makes it again, as in a new file,
 * then rewrites the file so nothing removed stays on disk. Prepared
 * statements prepare again on their next use.
 */
export function resetJobStore(store: JobStore): void {
  const { db } = store;
  // The foreign-key switch and VACUUM below only work between transactions.
  if (db.isTransaction)
    throw new Error("The job store can't be reset inside a transaction.");
  const imports = store
    .sql("SELECT source,completed_at,counts_json FROM legacy_workspace_imports")
    .all();
  const tables = () =>
    db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%'",
      )
      .all() as { name: string; sql: string }[];
  // Off for the drop, so no table checks one that is already gone. It only
  // changes outside a transaction.
  db.exec("PRAGMA foreign_keys = OFF");
  try {
    store.transaction(() => {
      // A full-text table goes first and takes its own tables with it.
      for (const { name, sql } of tables())
        if (/^CREATE VIRTUAL TABLE/iu.test(sql))
          db.exec(`DROP TABLE "${name}"`);
      for (const { name } of tables()) db.exec(`DROP TABLE "${name}"`);
      for (const ddl of JOB_STORE_SCHEMA) db.exec(ddl);
      markProofBankProvenanceBackfilled(db);
      reopenUnreadReceiptMisses(db);
      for (const row of imports)
        store
          .sql(
            "INSERT INTO legacy_workspace_imports(source,completed_at,counts_json) VALUES(?,?,?)",
          )
          .run(row.source!, row.completed_at!, row.counts_json!);
      store
        .sql(
          "INSERT OR IGNORE INTO legacy_workspace_imports(source,completed_at,counts_json) VALUES('job-finder-workspace.sqlite',?,'{}')",
        )
        .run(new Date().toISOString());
      // Existing repository/command handles still read these singleton rows.
      // Recreate only fresh defaults; reset never restores retired values.
      createProfileStore(store);
      createPreferencesStore(store);
      // Work stays paused until the whole reset finishes; its caller lowers
      // the pause last. The row also means the old workspace file is never
      // asked for a pause again.
      createActivityControlStore(store).save(RESET_IN_PROGRESS_PAUSE);
    });
  } finally {
    db.exec("PRAGMA foreign_keys = ON");
  }
  db.exec("VACUUM");
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  // Every view refreshes: stage lists and counts, Applications and Needs you,
  // and the job sites.
  store.notify({
    cause: "application",
    stages: [...jobStageValues],
    ids: null,
    searchId: null,
  });
  store.notify({ cause: "sites", stages: [], ids: null, searchId: null });
  store.notify({ cause: "profile", stages: [], ids: null, searchId: null });
  store.notify({ cause: "settings", stages: [], ids: null, searchId: null });
}
