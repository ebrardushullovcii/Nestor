import {
  type ApplicationResumeArtifact,
  type SubmissionOutcomeRecord,
} from "@nestor/contracts";
import { isExecutionSubmitted } from "../history/resume-artifact-reads";
import type {
  ConfirmedDetailSql,
  ExistingApplicationDetails,
} from "./confirmed-detail-types";
export function confirmedAttemptArtifact(input: {
  existing: ExistingApplicationDetails | undefined;
  targetAttempt: number;
  applicationId: number;
  sql: ConfirmedDetailSql;
  getResumeArtifact: (
    applicationId: number,
    attempt?: number,
  ) => ApplicationResumeArtifact | null;
  receipt: SubmissionOutcomeRecord;
}) {
  const {
    existing,
    targetAttempt,
    applicationId,
    sql,
    getResumeArtifact,
    receipt,
  } = input;
  const archivedResume =
    !existing || existing.attempt !== targetAttempt
      ? getResumeArtifact(applicationId, targetAttempt)
      : null;

  // When a prior attempt's send is confirmed while a newer attempt only saved
  // non-submitted work (or no work), archive the newer attempt's draft resume
  // separately and restore `application_details` for `targetAttempt`.
  // Symmetrically, when a newer attempt staged its resume via `setResumeArtifact`
  // (leaving an older non-submitted attempt in `application_details`) and then
  // confirmed before `saveWork`, archive the older attempt's resume and promote
  // `targetAttempt` into `application_details`.
  const replacingNewerNonSubmittedAttempt = Boolean(
    existing &&
    existing.attempt > targetAttempt &&
    archivedResume &&
    !isExecutionSubmitted(existing.execution_json),
  );
  const replacingOlderNonSubmittedAttempt = Boolean(
    existing &&
    existing.attempt < targetAttempt &&
    archivedResume &&
    !isExecutionSubmitted(existing.execution_json),
  );
  const replacingNonSubmittedAttempt =
    replacingNewerNonSubmittedAttempt || replacingOlderNonSubmittedAttempt;
  // Never pair a prior attempt's confirmed receipt with a newer attempt's
  // draft PDF when the prior attempt's own resume artifact is unavailable, and
  // never overwrite a newer attempt that is already submitted.
  if (
    existing &&
    existing.attempt > targetAttempt &&
    !replacingNewerNonSubmittedAttempt
  ) {
    return;
  }
  if (
    existing &&
    existing.attempt !== targetAttempt &&
    !replacingNonSubmittedAttempt &&
    existing.execution_json !== null &&
    existing.review_json !== null
  ) {
    return;
  }
  if (replacingNonSubmittedAttempt && existing) {
    sql(`INSERT OR IGNORE INTO application_resume_archive
      (application_id, attempt, resume_artifact_json) VALUES (?, ?, ?)`).run(
      applicationId,
      existing.attempt,
      existing.resume_artifact_json,
    );
    sql(
      "DELETE FROM application_resume_archive WHERE application_id = ? AND attempt = ?",
    ).run(applicationId, targetAttempt);
  }

  const preserveExistingAttempt = Boolean(
    existing &&
    existing.attempt !== targetAttempt &&
    !replacingNonSubmittedAttempt &&
    (existing.execution_json !== null ||
      existing.review_json !== null ||
      !archivedResume),
  );
  const resumeArtifactJson =
    existing && (existing.attempt === targetAttempt || preserveExistingAttempt)
      ? existing.resume_artifact_json
      : archivedResume
        ? JSON.stringify(archivedResume)
        : existing?.resume_artifact_json;
  if (!resumeArtifactJson) return;
  const detailAttempt = preserveExistingAttempt
    ? existing!.attempt
    : targetAttempt;
  const profileDigest = existing?.profile_digest ?? "";
  const authorityEnvelopeId = replacingNonSubmittedAttempt
    ? (receipt.authorityEnvelopeId ?? null)
    : (existing?.authority_envelope_id ?? receipt.authorityEnvelopeId ?? null);

  return {
    replacingNonSubmittedAttempt,
    resumeArtifactJson,
    detailAttempt,
    profileDigest,
    authorityEnvelopeId,
  };
}
