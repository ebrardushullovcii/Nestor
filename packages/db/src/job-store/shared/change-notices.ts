import type { JobChange } from "@nestor/contracts";
import type { DatabaseSync } from "node:sqlite";

import type { Statements } from "./statements";
import type { JobStore } from "./store";

/**
 * Write transactions and the change notices they send: a notice made inside a
 * transaction waits for its commit, and is dropped when it rolls back.
 */
export function createChangeNotices(db: DatabaseSync, sql: Statements) {
  const listeners = new Set<(change: JobChange) => void>();
  let depth = 0;
  let fitEvidenceRevision = 0;
  let pending: JobChange[] = [];

  const publish = (change: JobChange) => {
    if (change.cause === "application_fit" || change.cause === "saved_answers")
      fitEvidenceRevision++;
    for (const listener of listeners) listener(change);
  };

  const notify: JobStore["notify"] = (change, options) => {
    if (
      change.stages.length === 0 &&
      ![
        "sites",
        "profile",
        "profile_activity",
        "application_progress",
        "settings",
        "saved_answers",
        "ai_account",
      ].includes(change.cause)
    )
      return;
    // Record facts with the write. Publishing after commit must not advance
    // the revision again or restart the quiet period for parked questions.
    // Saved answers are the person's facts as much as the Profile is.
    if (
      (change.cause === "profile" && !options?.profileSetupOnly) ||
      change.cause === "saved_answers" ||
      (change.cause === "settings" && options?.applyingPermissionsChanged)
    )
      sql(`UPDATE application_facts_revision SET revision=revision+1, changed_at=?
        WHERE id=1`).run(Date.now());
    if (depth > 0) {
      if (
        change.cause === "profile" &&
        !pending.some((item) => item.cause === "profile")
      )
        sql("UPDATE profile_revision SET version=version+1 WHERE id=1").run();
      pending.push(change);
      return;
    }
    publish(change);
  };

  const transaction = <T>(write: () => T): T => {
    if (depth > 0) return write();
    db.exec("BEGIN IMMEDIATE");
    depth = 1;
    let result: T;
    try {
      result = write();
      db.exec("COMMIT");
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      pending = [];
      throw error;
    } finally {
      depth = 0;
    }
    const changes = pending;
    pending = [];
    for (const change of changes) publish(change);
    return result;
  };

  return {
    transaction,
    notify,
    onChange: (listener: (change: JobChange) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Grows with each change that can alter how jobs fit the person. */
    fitEvidenceRevision: () => fitEvidenceRevision,
    clear: () => listeners.clear(),
  };
}
