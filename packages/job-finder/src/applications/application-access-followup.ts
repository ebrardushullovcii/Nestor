import type { ApplicationRow, JobDetail } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import {
  readApplicationHandoffBlockers,
  recordApplicationHandoffBlocker,
} from "./application-handoff-blockers";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { executeApplicationForm } from "./application-form-execution";
import type { readApplicationFinalResult } from "./application-final-result";
import type { finishFailedApplicationResult } from "./application-failed-result";
import type { createFormProgress } from "./application-attempt-state";

type FinishApplicationAccessFollowupInput = {
  retainedTechnicalFailure: NonNullable<
    ApplicationStepResult<ReturnType<typeof finishFailedApplicationResult>>
  >["retainedTechnicalFailure"];
  finishTechnicalFailure: NonNullable<
    ApplicationStepResult<ReturnType<typeof finishFailedApplicationResult>>
  >["finishTechnicalFailure"];
  prepared: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["prepared"];
  applications: ApplicationStore;
  row: ApplicationRow;
  result: NonNullable<
    ApplicationStepResult<ReturnType<typeof executeApplicationForm>>
  >["result"];
  target: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
  snapshot: NonNullable<
    ReturnType<typeof readApplicationFinalResult>
  >["snapshot"];
  formProgress: ReturnType<typeof createFormProgress>;
  job: JobDetail;
  jobs: JobStore;
  closePage: (id: number, attempt: number) => Promise<void>;
  waiting: Map<number, number>;
  reviewRefill: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["reviewRefill"];
  showAccessPage: (row: ApplicationRow) => Promise<void>;
};

export function* finishApplicationAccessFollowup(
  state: FinishApplicationAccessFollowupInput,
) {
  const {
    retainedTechnicalFailure,
    finishTechnicalFailure,
    prepared,
    applications,
    row,
    result,
    target,
    snapshot,
    job,
    jobs,
    closePage,
    waiting,
    reviewRefill,
    showAccessPage,
  } = state;

  if (retainedTechnicalFailure) {
    yield* waitFor(finishTechnicalFailure());
    return;
  }
  // The raw engine's typed blockers distinguish access steps from technical failures.
  if (prepared && !prepared.pauses.some((pause) => pause.blocker))
    for (const task of applications.needsYou.accessForApplication(row.id))
      applications.needsYou.completeAccess(task.id, row.id);
  const { steps, ownBrowser, step } = readApplicationHandoffBlockers({
    prepared,
    result,
  });
  recordApplicationHandoffBlocker({
    step,
    prepared,
    result,
    target,
    snapshot,
    ownBrowser,
    formProgress: state.formProgress,
    job,
    jobs,
    applications,
    row,
    steps,
  });
  if (ownBrowser) {
    // Own-browser handoffs send the person to their external Chrome with the
    // answer sheet; close the blocked embedded tab and its subframes now.
    yield* waitFor(closePage(row.id, row.attempt));
    return;
  }
  if (result.state === "paused")
    applications.needsYou.retainOpenFactQuestions(row.id, row.attempt);
  if (applications.getApplication(row.id)?.state === "needs_you") {
    waiting.set(row.id, row.attempt);
    if (
      reviewRefill ||
      // Companion already posted a waiting card. Only a person's Open
      // action should bring a background Chrome window to the foreground.
      (!result.companionBrowserId &&
        applications.needsYou.accessForApplication(row.id).length &&
        !applications.isQuietNeedsYou(row.id))
    ) {
      yield* waitFor(showAccessPage(row));
    }
    return;
  }
  return true;
}
