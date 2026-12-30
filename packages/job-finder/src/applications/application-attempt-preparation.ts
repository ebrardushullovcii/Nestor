import type { ApplicationRow, JobDetail } from "@nestor/contracts";
import { waitFor } from "./application-step-runner";
import { readApplicationAdmission } from "./application-admission";
import { refreshApplicationPostingAndResume } from "./application-posting-refresh";
import { loadApplicationRunResume } from "./application-run-resume";
import { loadApplicationRunSettings } from "./application-run-settings";
import { continueApplicationPage } from "./application-page-continuation";
import { readApplicationRunAttachments } from "./application-run-attachments";
import { readApplicationRunHistory } from "./application-run-history";
import { buildApplicationFlowInput } from "./application-flow-input";
import type { ApplicationAttemptDependencies } from "./application-attempt-dependencies";

export function* prepareApplicationAttempt(
  attempt: { row: ApplicationRow; signal: AbortSignal },
  ports: Pick<
    ApplicationAttemptDependencies,
    | "jobs"
    | "resumes"
    | "deps"
    | "applications"
    | "browser"
    | "getHttpPageReader"
    | "current"
    | "waiting"
    | "activeWriteLeases"
    | "matchesCurrentApprovedAggressive"
    | "activeRunState"
    | "modeFor"
    | "sourceFor"
    | "accountSiteFor"
    | "listingDiscovery"
  >,
) {
  const { row } = attempt;
  const candidate = yield* loadCandidateApplicationAttempt(attempt, ports);
  if (!candidate) return;
  const {
    job,
    savedProfile,
    settings,
    searchPreferences,
    sourceInstructionArtifacts,
    admission,
    resumeFiles,
  } = candidate;
  let { previous } = resumeFiles;
  const runSettingsResult = yield* loadApplicationRunSettings({
    savedProfile,
    ...admission,
    job,
    ...ports,
    ...attempt,
    artifact: resumeFiles.artifact,

    settings,

    sourceInstructionArtifacts,
  });
  if (!runSettingsResult) return;
  const authority = { envelope: runSettingsResult.envelope };
  const page = yield* continueApplicationPage({
    get previous() {
      return previous;
    },
    set previous(value) {
      previous = value;
    },
    ...ports,
    ...attempt,
    ...runSettingsResult,
    job,

    preparedSnapshot: resumeFiles.preparedSnapshot,
  });
  if (!page) return;

  const attachments = yield* readApplicationRunAttachments({
    previous,
    keptPage: page.keptPage,
    ...ports,
    row,
    target: runSettingsResult.target,
    job,
    envelope: authority.envelope,

    renderedResume: resumeFiles.renderedResume,
    artifact: resumeFiles.artifact,
  });
  const history = yield* readApplicationRunHistory({
    ...ports,
    row,
    ...runSettingsResult,

    ...attachments,
    previous,
    artifact: resumeFiles.artifact,
    keptPage: page.keptPage,
  });
  const { facts } = buildApplicationFlowInput({
    instructions: runSettingsResult.instructions,
    job,
    ...ports,
    ...admission,
    runSettings: runSettingsResult.runSettings,
    ...resumeFiles,
    ...attachments,
    sends: runSettingsResult.sends,
    get envelope() {
      return authority.envelope;
    },
    set envelope(value) {
      authority.envelope = value;
    },
    mode: runSettingsResult.mode,
    identity: runSettingsResult.identity,
    ...history,
    ...page,
    settings,

    ...attempt,
  });

  return {
    page,
    runSettingsResult,
    resumeFiles,
    attachments,
    history,
    job,
    previous,
    admission,
    authority,
    facts,
    searchPreferences,
  };
}

function* loadCandidateApplicationAttempt(
  attempt: { row: ApplicationRow; signal: AbortSignal },
  ports: Pick<
    ApplicationAttemptDependencies,
    | "jobs"
    | "resumes"
    | "deps"
    | "applications"
    | "browser"
    | "getHttpPageReader"
    | "current"
    | "waiting"
    | "activeWriteLeases"
    | "matchesCurrentApprovedAggressive"
    | "activeRunState"
    | "modeFor"
    | "sourceFor"
    | "accountSiteFor"
    | "listingDiscovery"
  >,
) {
  const { row } = attempt;
  const { jobs, resumes, deps } = ports;
  const savedJob = jobs.getJob(row.jobId);
  // The resume at the person's chosen level, approved or not: approval is
  // their own marker and is recorded with the file, never a condition.
  let resume = resumes.get(row.jobId);
  if (!savedJob) throw new Error("This job is no longer saved.");
  let job: JobDetail = savedJob;
  const {
    profile: savedProfile,
    settings,
    searchPreferences,
    sourceInstructionArtifacts = [],
  } = yield* waitFor(deps.readInputs());
  const admission = readApplicationAdmission({
    get resume() {
      return resume;
    },
    set resume(value) {
      resume = value;
    },
    settings,
    savedProfile,
    ...ports,
    row,
    job,
    searchPreferences,
  });
  if (!admission) return;

  if (
    !(yield* refreshApplicationPostingAndResume({
      ...admission,
      get job() {
        return job;
      },
      set job(value) {
        job = value;
      },
      ...ports,

      ...attempt,

      get resume() {
        return resume;
      },
      set resume(value) {
        resume = value;
      },
    }))
  )
    return;
  const resumeFiles = yield* loadApplicationRunResume({
    ...ports,
    ...attempt,
    ...admission,
    job,

    resume: resume!,
    settings,
  });
  if (!resumeFiles) return;

  return {
    job,
    savedProfile,
    settings,
    searchPreferences,
    sourceInstructionArtifacts,
    admission,
    resumeFiles,
  };
}
