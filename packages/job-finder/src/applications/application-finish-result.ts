import type { ReadyApplicationSend } from "./application-ready-send";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ApplicationResumeArtifact,
  ApplicationRow,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import type { sanitizeApplicationResult } from "./application-result-evidence";
import type { ApplicationStepResult } from "./application-step-runner";
import { finishReadyApplicationResult } from "./application-ready-result";
import { recordApplicationNonReadyResult } from "./application-application-disposition";
import type { loadApplicationRunResume } from "./application-run-resume";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { readApplicationRunHistory } from "./application-run-history";
import type { executeApplicationForm } from "./application-form-execution";
import type { readApplicationFinalResult } from "./application-final-result";
import type { saveFinalApplicationWork } from "./application-final-storage";
import type { recordApplicationEligibilityFollowup } from "./application-eligibility-followup";
import type { createFormProgress } from "./application-attempt-state";

type FinishApplicationResultInput = {
  result: NonNullable<
    ApplicationStepResult<ReturnType<typeof executeApplicationForm>>
  >["result"];
  switchedToAlwaysApplyMidRun: NonNullable<
    ApplicationStepResult<
      ReturnType<typeof recordApplicationEligibilityFollowup>
    >
  >["switchedToAlwaysApplyMidRun"];
  jobs: JobStore;
  applications: ApplicationStore;
  row: ApplicationRow;
  recordedSiteQuotaCooldown: NonNullable<
    ReturnType<typeof saveFinalApplicationWork>
  >["recordedSiteQuotaCooldown"];
  sanitizedResult: NonNullable<
    ReturnType<typeof sanitizeApplicationResult>
  >["sanitizedResult"];
  closePage: (id: number, attempt: number) => Promise<void>;
  prepared: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["prepared"];
  recordedSend: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["recordedSend"];
  matchesCurrentApprovedAggressive: (
    jobId: number,
    candidate: Pick<
      ApplicationResumeArtifact,
      "level" | "approvedAt" | "sha256" | "filePath" | "exportArtifactId"
    > | null,
  ) => boolean;
  artifact: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["artifact"];
  send: (input: ReadyApplicationSend) => Promise<void>;
  envelope: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["envelope"];
  profileDigest: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["profileDigest"];
  signal: AbortSignal;
  formProgress: ReturnType<typeof createFormProgress>;
  earlierSend: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["earlierSend"];
  sends: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["sends"];
  leaveForPerson: (row: ApplicationRow, reason?: string) => Promise<void>;
  reviewRefill: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["reviewRefill"];
  browser: BrowserSessionRuntime;
  identity: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["identity"];
  onError: (error: unknown) => void;
};

export function* finishApplicationResult(state: FinishApplicationResultInput) {
  const {
    result,
    switchedToAlwaysApplyMidRun,
    jobs,
    applications,
    row,
    recordedSiteQuotaCooldown,
    sanitizedResult,
    closePage,
    prepared,
    recordedSend,
    matchesCurrentApprovedAggressive,
    artifact,
    send,
    envelope,
    profileDigest,
    signal,
    earlierSend,
    sends,
    leaveForPerson,
    reviewRefill,
    browser,
    identity,
    onError,
  } = state;

  if (
    !(yield* recordApplicationNonReadyResult({
      result,
      switchedToAlwaysApplyMidRun,
      jobs,
      applications,
      row,
      recordedSiteQuotaCooldown,
      sanitizedResult,
      closePage,
    }))
  )
    return;
  yield* finishReadyApplicationResult({
    recordedSiteQuotaCooldown,
    prepared,
    applications,
    row,
    closePage,
    recordedSend,
    matchesCurrentApprovedAggressive,
    artifact,
    send,
    envelope,
    profileDigest,
    signal,
    formProgress: state.formProgress,
    earlierSend,
    sends,
    sanitizedResult,
    leaveForPerson,
    reviewRefill,
    browser,
    identity,
    onError,
  });
}
