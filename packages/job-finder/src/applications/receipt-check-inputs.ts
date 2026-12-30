import type {
  ApplicationResumeArtifact,
  ApplicationRow,
  CandidateProfile,
} from "@nestor/contracts";
import type { JobStore } from "@nestor/db/job-store";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { waitFor, type ApplicationStepResult } from "./application-step-runner";
import type { readReceiptCheckHistory } from "./receipt-check-history";

export function* readReceiptCheckInputs(state: {
  jobs: JobStore;
  row: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["row"];
  previousReceipt: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["previousReceipt"];
  browserReady: boolean;
  deps: ApplicationServiceDeps;
  resolveResumeArtifactForCheck: (
    row: ApplicationRow,
    profile: CandidateProfile,
  ) => Promise<ApplicationResumeArtifact | null>;
}) {
  const { jobs, row, previousReceipt, deps, resolveResumeArtifactForCheck } =
    state;

  const job = jobs.getJob(row.jobId);
  if (!job) {
    return {
      completed: {
        checked: false,
        state: row.state,
        outcome: previousReceipt?.outcome ?? null,
        summary: null,
      },
    };
  }
  if (!state.browserReady && deps.waitForBrowserReady) {
    yield* waitFor(deps.waitForBrowserReady());
    state.browserReady = true;
  }
  const {
    profile,
    settings,
    searchPreferences,
    sourceInstructionArtifacts = [],
  } = yield* waitFor(deps.readInputs());
  const artifact = yield* waitFor(resolveResumeArtifactForCheck(row, profile));
  if (!artifact) {
    return {
      completed: {
        checked: false,
        state: row.state,
        outcome: previousReceipt?.outcome ?? null,
        summary:
          "No resume file is available to open the verification session.",
      },
    };
  }
  return {
    job,
    profile,
    settings,
    searchPreferences,
    sourceInstructionArtifacts,
    artifact,
  };
}
