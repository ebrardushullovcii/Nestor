import type { ApplicationRow, JobDetail } from "@nestor/contracts";
import { readApplicationAdmission } from "../admission/application-admission";
import { refreshApplicationPostingAndResume } from "../posting-review/application-posting-refresh";
import { loadApplicationRunResume } from "./application-run-resume";
import { loadApplicationRunSettings } from "../admission/application-run-settings";
import { continueApplicationPage } from "../page-handoffs/application-page-continuation";
import { readApplicationRunAttachments } from "./application-run-attachments";
import { readApplicationRunHistory } from "../send-records/application-run-history";
import { buildApplicationFlowInput } from "../run/application-flow-input";
import type { ApplicationAttemptDependencies } from "../attempts/application-attempt-dependencies";

export async function prepareApplicationAttempt(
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
  const candidate = await loadCandidateApplicationAttempt(attempt, ports);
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
  const runSettingsResult = await loadApplicationRunSettings({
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
  const page = await continueApplicationPage({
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

  const attachments = await readApplicationRunAttachments({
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
  const history = await readApplicationRunHistory({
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

async function loadCandidateApplicationAttempt(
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
  } = await deps.readInputs();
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
    !(await refreshApplicationPostingAndResume({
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
  const resumeFiles = await loadApplicationRunResume({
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
