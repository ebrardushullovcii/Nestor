import {
  AiBehaviorPreferenceSchema,
  writesResumesOnShortlist,
  type ApplicationRow,
  type CandidateProfile,
  type JobDetail,
  type JobFinderSettings,
  type JobSearchPreferences,
  applicationPageUrl,
  type SiteQuotaCooldown,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createResumeStore } from "@nestor/db/job-store";
import {
  resolveProfileResumeLevel,
  RESUME_WRITER_VERSION,
} from "../../resumes/write-resume";
import { AggressiveApprovalInvalidatedError } from "../preparation/application-resume-approval";

import { checkApplicationEmployerPacing } from "../queue/application-admission-pacing";
import { formatSiteQuotaPauseReason } from "../queue/pacing-and-quota";

type ReadApplicationAdmissionInput = {
  resume: ReturnType<ReturnType<typeof createResumeStore>["get"]>;
  settings: JobFinderSettings;
  savedProfile: CandidateProfile;
  applications: ApplicationStore;
  row: ApplicationRow;
  job: JobDetail;
  searchPreferences: JobSearchPreferences;
  resumes: ReturnType<typeof createResumeStore>;
};

export function readApplicationAdmission(state: ReadApplicationAdmissionInput) {
  const {
    settings,
    savedProfile,
    applications,
    row,
    job,
    searchPreferences,
    resumes,
  } = state;

  const recoverableReadRetry =
    state.resume?.state === "failed" && state.resume.recoverableRead === true;
  const onDemandAllowed =
    !writesResumesOnShortlist(settings) || recoverableReadRetry;
  function resolveResumeAvailability() {
    return (
      onDemandAllowed &&
      (!state.resume || state.resume.state === "queued" || recoverableReadRetry)
    );
  }
  const needsOnDemandResume = resolveResumeAvailability();
  if (!needsOnDemandResume && state.resume?.state !== "ready")
    throw new Error(
      "This job's resume is being written again. Apply again once it is ready.",
    );
  const profile = savedProfile;
  const behavior = AiBehaviorPreferenceSchema.parse(
    settings.aiBehavior ?? {},
  ).applying;
  const personSendEarly = applications.isPersonSend(row.id);
  const queuedInBulk = applications.isQueuedInBulk(row.id);
  const checkApplicationSiteQuotaResult = checkApplicationSiteQuota({
    job,
    applications,
    row,
    personSendEarly,
    queuedInBulk,
  });
  if (!checkApplicationSiteQuotaResult) return;
  const { earlySiteCooldown } = checkApplicationSiteQuotaResult;
  const checkApplicationEmployerPacingResult = checkApplicationEmployerPacing({
    behavior,
    applications,
    job,
    row,
    personSendEarly,
    queuedInBulk,
  });
  if (!checkApplicationEmployerPacingResult) return;
  const { earlyPacing, employerWeeklyLimit } =
    checkApplicationEmployerPacingResult;
  const targetLevel =
    state.resume?.level ??
    resolveProfileResumeLevel({ searchPreferences, settings });
  if (
    targetLevel === "aggressive" &&
    (!state.resume ||
      state.resume.state !== "ready" ||
      !state.resume.approvedAt)
  ) {
    throw new AggressiveApprovalInvalidatedError();
  }
  function prepareOriginalResume() {
    if (needsOnDemandResume && targetLevel === "original") {
      if (recoverableReadRetry) resumes.requeueFailed(row.jobId);
      const originalLease = resumes.startWritingLease(row.jobId, "original");
      if (originalLease) {
        if (originalLease.level === "original") {
          resumes.finishWriting(row.jobId, null, originalLease);
        } else {
          resumes.requeue(row.jobId, originalLease);
        }
      }
      state.resume = resumes.get(row.jobId);
      if (!state.resume || state.resume.state !== "ready")
        throw new Error(
          "This job's resume is being written again. Apply again once it is ready.",
        );
    }
  }
  prepareOriginalResume();
  // Verify live posting status (closed, waitlist/closed-intake,
  // region-ineligibility, employer cooldown) BEFORE invoking resume_writer,
  // both for on-demand resume generation and for retiring legacy drafts.
  // A person-confirmed Send on a Fill-in-for-me application reuses its
  // prepared/approved resume artifact directly and never re-tailors.
  const isDailyRun = applications.isDailyRunOwned(row.id);
  const conflictConfirmed = applications.isEligibilityConflictConfirmed(row.id);
  function resolveEligibilityConflictPolicy() {
    return isDailyRun
      ? ("skip" as const)
      : conflictConfirmed ||
          behavior.eligibilityConflictBehavior === "always_apply"
        ? ("always_apply" as const)
        : behavior.eligibilityConflictBehavior;
  }
  const eligibilityConflictPolicy = resolveEligibilityConflictPolicy();
  const needsLegacyRewrite =
    !personSendEarly &&
    !needsOnDemandResume &&
    state.resume!.level !== "original" &&
    state.resume!.draft?.writerVersion !== RESUME_WRITER_VERSION;
  return {
    earlyPacing,
    profile,
    behavior,
    personSendEarly,
    earlySiteCooldown,
    employerWeeklyLimit,
    targetLevel,
    isDailyRun,
    conflictConfirmed,
    eligibilityConflictPolicy,
    needsLegacyRewrite,
    needsOnDemandResume,
    recoverableReadRetry,
  };
}

export function checkApplicationSiteQuota(state: {
  job: JobDetail;
  applications: ApplicationStore;
  row: ApplicationRow;
  personSendEarly: boolean;
  queuedInBulk: boolean;
}) {
  const { job, applications, row, personSendEarly, queuedInBulk } = state;

  const earlyTargetOrigin = URL.parse(applicationPageUrl(job))?.origin ?? null;
  const earlyCandidateOrigins = [
    ...(earlyTargetOrigin ? [earlyTargetOrigin] : []),
    ...applications.originsForApplications([row.id]),
  ];
  let earlySiteCooldown: SiteQuotaCooldown | null = null;
  for (const candidateOrigin of earlyCandidateOrigins) {
    const match = applications.getActiveSiteQuotaCooldown(candidateOrigin, {
      company: job.company,
    });
    if (match) {
      earlySiteCooldown = match;
      break;
    }
  }
  if (
    !personSendEarly &&
    earlySiteCooldown &&
    (queuedInBulk ||
      Date.parse(row.queuedAt) <= Date.parse(earlySiteCooldown.recordedAt))
  ) {
    applications.pauseRunningForSiteQuota(
      row.id,
      row.attempt,
      formatSiteQuotaPauseReason(earlySiteCooldown),
    );
    return;
  }
  return { earlySiteCooldown };
}
