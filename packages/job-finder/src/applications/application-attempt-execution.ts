import type { ApplicationRow } from "@nestor/contracts";
import { executeApplicationForm } from "./application-form-execution";
import type { ApplicationAttemptDependencies } from "./application-attempt-dependencies";
import type { ApplicationStepResult } from "./application-step-runner";
import type { prepareApplicationAttempt } from "./application-attempt-preparation";
import type { createApplicationAttemptProgress } from "./application-attempt-progress";

export function* executePreparedApplicationAttempt(
  attempt: { row: ApplicationRow; signal: AbortSignal },
  ports: Pick<
    ApplicationAttemptDependencies,
    | "updateActiveSiteKey"
    | "siteProfileFor"
    | "applications"
    | "pickerAttemptsAfterAnswers"
    | "deps"
    | "confirmedUploadFields"
    | "jobs"
    | "resumeForPress"
    | "matchesCurrentApprovedAggressive"
    | "browser"
    | "submitOnObservedForm"
    | "offline"
    | "lostNetwork"
  >,
  prepared: NonNullable<
    ApplicationStepResult<ReturnType<typeof prepareApplicationAttempt>>
  >,
  progress: NonNullable<ReturnType<typeof createApplicationAttemptProgress>>,
) {
  const {
    facts,
    runSettingsResult,
    resumeFiles,
    job,
    previous,
    searchPreferences,
  } = prepared;

  const { authority, history, admission, attachments, page } = prepared;
  const {
    retention,
    mailbox,
    confirmedWork,
    linkedAnswers,
    progressWriter,
    presses,
    snapshots,
  } = progress;
  const { result } = yield* executeApplicationForm({
    ...progress,
    facts,
    ...ports,
    ...attempt,
    ...retention,

    accountSite: runSettingsResult.accountSite,
    artifact: resumeFiles.artifact,
    ...admission,

    job,
    ...mailbox,
    ...confirmedWork,
    ...linkedAnswers,
    ...attachments,

    previous,
    describeForRun: runSettingsResult.describeForRun,

    identity: runSettingsResult.identity,
    searchPreferences,

    get envelope() {
      return authority.envelope;
    },
    runSettings: runSettingsResult.runSettings,

    ...history,
    ...progressWriter,

    preparedSnapshot: resumeFiles.preparedSnapshot,
    ...page,

    mode: runSettingsResult.mode,
    ...presses,
    ...snapshots,

    target: runSettingsResult.target,
  });

  return { result };
}
