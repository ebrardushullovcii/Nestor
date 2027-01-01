import {
  type ApplicationRow,
  type ApplicationResumeArtifact,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { finalizeConfirmedSubmissionProjection } from "../submission-details/confirmed-submission-details";
import { createProfileStore } from "../../profile/profile-store";
import { createNeedsYouStore } from "../../needs-you/needs-you";
import {
  applicationModelWaits,
  modelWaitFor,
} from "../../status/application-model-waits";
import { profileDataDirectory } from "../../documents/profile-folder";
import { rebaseApplicationResumeArtifacts } from "../../documents/rebase-application-rows";
import { readApplicationStatuses } from "../../status/application-status-reads";
import type { JobStore } from "../../shared/store";
import {
  type Row,
  COLUMNS,
  NO_TRACKER_ROW_STATUS,
  toStoredRow,
} from "../history/application-rows";
import {
  getResumeArtifactFromStore,
  parseRebasedResumeArtifact as parseRebasedResumeArtifactWithDir,
} from "../history/resume-artifact-reads";
export function applicationContext(store: JobStore) {
  // Retired approvals must be revoked before any Apply reader can queue them,
  // including callers that have not opened Profile or the workspace yet.
  createProfileStore(store);
  rebaseApplicationResumeArtifacts(store);
  const { sql } = store;
  const dataDir = profileDataDirectory(store);
  const parseRebasedResumeArtifact = (
    rawJson: string,
  ): ApplicationResumeArtifact | null =>
    parseRebasedResumeArtifactWithDir(rawJson, dataDir);

  const getResumeArtifact = (
    id: number,
    attempt?: number,
  ): ApplicationResumeArtifact | null =>
    getResumeArtifactFromStore(sql, dataDir, id, attempt);

  // Keep the previous attempt's complete reference before replacing its work.
  const archivePreviousResume = (id: number, attempt: number): void => {
    sql(`INSERT OR IGNORE INTO application_resume_archive (application_id, attempt, resume_artifact_json)
      SELECT application_id, attempt, resume_artifact_json FROM application_details
      WHERE application_id = ? AND attempt < ?`).run(id, attempt);
  };

  const finalizeConfirmedSubmission = (
    jobId: number,
    applicationId: number,
    fallbackAttempt: number,
    receipt: SubmissionOutcomeRecord,
    submittedAtMs: number,
  ): void => {
    finalizeConfirmedSubmissionProjection({
      store,
      dataDir,
      jobId,
      applicationId,
      fallbackAttempt,
      receipt,
      submittedAtMs,
    });
  };
  const changed = (ids: number[] | null = null, deliveryChanged = false) =>
    store.notify({
      cause: "application",
      ...(deliveryChanged ? { deliveryChanged: true } : {}),
      stages: ["resume", "applied"],
      ids,
      searchId: null,
    });
  const deliveryChanged = (jobId: number) => changed([jobId], true);
  const modelWaits = applicationModelWaits(store);
  /**
   * Each row with where it stands. The status comes from the one rule in a
   * read of its own, for all the rows at once: the statements above stay
   * short, and the rule is compiled once however they are filtered.
   */
  const toRows = <T extends Row>(rows: readonly T[]): ApplicationRow[] => {
    // Read by job: a job has one application, and its tracker row is
    // looked up by the job's id.
    const statuses = readApplicationStatuses(
      sql,
      rows.map((row) => row.job_id),
    );
    return rows.map((row) => ({
      ...toStoredRow(row, statuses.get(row.job_id) ?? NO_TRACKER_ROW_STATUS),
      ...modelWaitFor(store, {
        id: row.id,
        state: row.state,
        attempt: row.attempt,
        receiptCheckPending: row.receipt_check_pending,
      }),
    }));
  };

  const getApplication = (id: number): ApplicationRow | null => {
    const row = sql(
      `SELECT ${COLUMNS} FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = ?`,
    ).get(id) as Row | undefined;
    return row ? (toRows([row])[0] ?? null) : null;
  };
  const needsYou = createNeedsYouStore(store, changed);
  /** A sent application waits for a reply, so it stands with the active ones. */
  const leaveArchive = (jobId: number) =>
    sql(
      "UPDATE tracker SET archived_at = NULL WHERE job_id = ? AND archived_at IS NOT NULL",
    ).run(jobId);
  return {
    store,
    sql,
    dataDir,
    parseRebasedResumeArtifact,
    getResumeArtifact,
    archivePreviousResume,
    finalizeConfirmedSubmission,
    changed,
    deliveryChanged,
    modelWaits,
    toRows,
    getApplication,
    needsYou,
    leaveArchive,
  };
}
export type ApplicationContext = ReturnType<typeof applicationContext>;
