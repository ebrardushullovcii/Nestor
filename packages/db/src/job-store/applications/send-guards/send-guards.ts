import { sendGuardCache, type SendGuardCacheOptions } from "./send-guard-cache";
import { sendGuardStateStore } from "./send-guard-state";
import { resolvedSubmissionProjection } from "../submission-details/resolved-submission-projection";
import { createApplicationAnswerSnapshotRepositoryMethods } from "../../../application-answer-snapshot-repository";
import type { ApplicationAnswerSnapshotRepository } from "../../../application-answer-snapshot-repository-types";
import { createApplicationAuthorityRepositoryMethods } from "../../../application-authority-repository";
import type { ApplicationAuthorityRepository } from "../../../application-authority-repository-types";
import type { JobStore } from "../../shared/store";

export type SendGuards = ApplicationAuthorityRepository &
  ApplicationAnswerSnapshotRepository;

/**
 * The send guards over the job store. Each collection is read when the
 * guard first asks for it, every row checked against its schema, so a
 * changed or damaged row stops the guard instead of passing it. A change
 * runs in one immediate transaction and writes only the rows it changed.
 */
export function createSendGuards(
  store: JobStore,
  options?: SendGuardCacheOptions,
): SendGuards {
  const { sql } = store;
  const stateStore = sendGuardStateStore(store, sendGuardCache(store, options));
  return {
    ...createApplicationAuthorityRepositoryMethods(
      stateStore,
      resolvedSubmissionProjection(store),
      (previous) =>
        Boolean(
          sql(`SELECT 1 FROM applications
            WHERE job_id = ? AND CAST(job_id AS TEXT) = ? AND 'application_' || id = ?
              AND (submission_outcome_id = ?
                OR (submission_outcome_id IS NULL AND json_valid(submission_outcome_json)
                  AND json_extract(submission_outcome_json, '$.id') = ?))`).get(
            previous.jobId,
            previous.jobId,
            previous.applicationRecordId,
            previous.id,
            previous.id,
          ),
        ),
    ),
    ...createApplicationAnswerSnapshotRepositoryMethods(stateStore),
  };
}
