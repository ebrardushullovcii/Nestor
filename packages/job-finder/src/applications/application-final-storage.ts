import { recordEmployerPageLocation } from "../job-search/employer-page-location";
import type {
  ApplicationRow,
  JobDetail,
  SiteQuotaCooldown,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import { sanitizeDurableMailboxEvidence } from "@nestor/core/run-trace";
import { formatSiteQuotaPauseReason } from "./pacing-and-quota";
import type { sanitizeApplicationResult } from "./application-result-evidence";
import type { ApplicationStepResult } from "./application-step-runner";
import type { loadApplicationRunResume } from "./application-run-resume";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { readApplicationRunAttachments } from "./application-run-attachments";
import type { readApplicationFinalResult } from "./application-final-result";
import type { readEffectiveApplicationResult } from "./application-effective-results";
import type { buildFinalApplicationWork } from "./application-final-work";

type SaveFinalApplicationWorkInput = {
  current: (row: ApplicationRow) => boolean;
  row: ApplicationRow;
  jobs: JobStore;
  priorSubmittedAttempt: NonNullable<
    ApplicationStepResult<ReturnType<typeof readEffectiveApplicationResult>>
  >["priorSubmittedAttempt"];
  priorSubmittedResume: NonNullable<
    ReturnType<typeof buildFinalApplicationWork>
  >["priorSubmittedResume"];
  priorSubmittedDetails: NonNullable<
    ReturnType<typeof buildFinalApplicationWork>
  >["priorSubmittedDetails"];
  applications: ApplicationStore;
  effectiveSubmitted: NonNullable<
    ApplicationStepResult<ReturnType<typeof readEffectiveApplicationResult>>
  >["effectiveSubmitted"];
  profileDigest: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["profileDigest"];
  priorUncertainAttempt: NonNullable<
    ApplicationStepResult<ReturnType<typeof readEffectiveApplicationResult>>
  >["priorUncertainAttempt"];
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  artifact: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["artifact"];
  finalWorkExecution: NonNullable<
    ReturnType<typeof buildFinalApplicationWork>
  >["finalWorkExecution"];
  finalWorkReview: NonNullable<
    ReturnType<typeof buildFinalApplicationWork>
  >["finalWorkReview"];
  envelope: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["envelope"];
  settledIds: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["settledIds"];
  prepared: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["prepared"];
  sanitizedResult: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["sanitizedResult"];
  origin: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["origin"];
  evidenceOptions: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["evidenceOptions"];
  job: JobDetail;
};

export function saveFinalApplicationWork(state: SaveFinalApplicationWorkInput) {
  const {
    current,
    row,
    jobs,
    priorSubmittedAttempt,
    priorSubmittedResume,
    priorSubmittedDetails,
    applications,
    effectiveSubmitted,
    profileDigest,
    priorUncertainAttempt,
    previous,
    artifact,
    finalWorkExecution,
    finalWorkReview,
    envelope,
    settledIds,
    prepared,
    sanitizedResult,
    origin,
    evidenceOptions,
    job,
  } = state;

  let recordedSiteQuotaCooldown: SiteQuotaCooldown | null = null;
  if (
    !current(row) ||
    !jobs.transaction(() => {
      const saved =
        priorSubmittedAttempt !== null
          ? priorSubmittedResume && priorSubmittedDetails
            ? applications.saveConfirmedSubmissionWork(row.id, {
                currentAttempt: row.attempt,
                attempt: priorSubmittedAttempt,
                resumeArtifact: priorSubmittedResume,
                execution: priorSubmittedDetails.execution,
                reviewCard: priorSubmittedDetails.reviewCard,
                authorityEnvelopeId:
                  effectiveSubmitted?.authorityEnvelopeId ?? null,
                profileDigest,
              })
            : true
          : priorUncertainAttempt !== null &&
              previous?.attempt === priorUncertainAttempt
            ? true
            : applications.saveWork(row.id, {
                attempt: row.attempt,
                resumeArtifact: artifact,
                execution: finalWorkExecution,
                reviewCard: finalWorkReview,
                authorityEnvelopeId: envelope?.id ?? null,
                profileDigest,
              });
      if (!saved) return false;
      applications.needsYou.settleFactQuestions(
        row.id,
        row.attempt,
        settledIds,
      );
      applications.needsYou.clearPriorEligibilityConflictConfirm(
        row.id,
        row.attempt,
      );
      if (prepared?.employerPageLocation)
        recordEmployerPageLocation(
          jobs,
          row.jobId,
          prepared.employerPageLocation,
        );
      function recordSiteQuotaInTransaction() {
        const reportedSiteQuota =
          prepared?.siteQuotaReached ?? sanitizedResult.siteQuotaReached;
        if (reportedSiteQuota) {
          const normalizedQuotaOrigin =
            URL.parse(reportedSiteQuota.origin)?.origin ?? origin;
          const quotaEmployer =
            reportedSiteQuota.scope === "platform"
              ? null
              : reportedSiteQuota.employer
                ? sanitizeDurableMailboxEvidence(
                    reportedSiteQuota.employer,
                    evidenceOptions,
                  )
                : job.company.trim() || null;
          const recordedCooldown = applications.recordSiteQuotaCooldown({
            origin: normalizedQuotaOrigin,
            quote: sanitizeDurableMailboxEvidence(
              reportedSiteQuota.quote,
              evidenceOptions,
            ),
            scope: reportedSiteQuota.scope,
            employer: quotaEmployer,
            resetKind: reportedSiteQuota.resetKind ?? null,
            resetAt: reportedSiteQuota.resetAt ?? null,
            resetHint: reportedSiteQuota.resetHint
              ? sanitizeDurableMailboxEvidence(
                  reportedSiteQuota.resetHint,
                  evidenceOptions,
                )
              : null,
            cooldownHours: reportedSiteQuota.cooldownHours ?? null,
            sourceApplicationId: row.id,
          });
          recordedSiteQuotaCooldown = recordedCooldown;
          applications.pauseQueuedForSiteQuota(
            recordedCooldown.origin,
            formatSiteQuotaPauseReason(recordedCooldown),
            {
              excludeApplicationId: row.id,
              scope: recordedCooldown.scope,
              employerKey: recordedCooldown.employerKey,
            },
          );
        }
      }
      recordSiteQuotaInTransaction();
      return true;
    })
  )
    return;
  return { recordedSiteQuotaCooldown };
}
