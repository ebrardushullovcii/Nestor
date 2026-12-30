import type { createModelUsageRecorder } from "@nestor/ai-providers";
import { parseUsageSiteId, withModelUsageContext } from "@nestor/ai-providers";
import { isWaitingSendOutcome } from "./uncertain-send-settlement";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ApplicationAttemptProgress,
  ApplicationResumeArtifact,
  CandidateProfile,
  CheckUncertainSendResult,
  JobSite,
  JobSiteProfileReport,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import { withTraceScope } from "@nestor/core/run-trace";
import type { originalProfileResume } from "../applying/agent-application-preparation";
import { createApplyFormPreparer } from "../applying/agent-application-preparation";
import type { currentSendOutcomes } from "../applying/current-send-outcomes";
import type { ApplicationServiceDeps } from "./application-service-deps";
import { createApplyHistoryReader } from "./application-history";
import type { readReceiptCheckObservations } from "./application-receipt-handoff";
import type { ApplicationStepResult } from "./application-step-runner";
import { createApplicationReceiptReport } from "./application-receipt-report";
import type { readReceiptCheckHistory } from "./receipt-check-history";
import type { readReceiptCheckInputs } from "./receipt-check-inputs";
import type { bindReceiptCheckPage } from "./receipt-check-page";
import type { readReceiptCheckInstructions } from "./receipt-check-instructions";
import type { buildReceiptCheckFlowInput } from "./receipt-check-flow-input";

type CreateReceiptCheckBrowserFlowInput = {
  buildFacts: NonNullable<
    ReturnType<typeof buildReceiptCheckFlowInput>
  >["buildFacts"];
  id: number;
  job: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckInputs>>,
    { completed: unknown }
  >["job"];
  identity: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["identity"];
  usageRecorder: ReturnType<typeof createModelUsageRecorder>;
  browser: BrowserSessionRuntime;
  updateUncertainCheckSiteKey: (id: number, nextSiteKey: string | null) => void;
  siteProfileFor: (
    site: JobSite | null,
    artifact: ApplicationResumeArtifact,
    profile: CandidateProfile,
    signal: AbortSignal,
  ) =>
    | {
        label: string;
        url: string;
        original: ReturnType<typeof originalProfileResume> | undefined;
        save: (
          report: JobSiteProfileReport,
          uploadedDocumentId?: string,
        ) => boolean;
      }
    | undefined;
  accountSite: NonNullable<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckInstructions>>
  >["accountSite"];
  profile: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckInputs>>,
    { completed: unknown }
  >["profile"];
  signal: AbortSignal;
  applications: ApplicationStore;
  searchPreferences: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckInputs>>,
    { completed: unknown }
  >["searchPreferences"];
  deps: ApplicationServiceDeps;
  uncertainSendObservations: NonNullable<
    ReturnType<typeof readReceiptCheckObservations>
  >["uncertainSendObservations"];
  earlierSend: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["earlierSend"];
  investigations: NonNullable<ApplicationAttemptProgress["investigations"]>;
  readSendHistory: () => ReturnType<typeof currentSendOutcomes>;
  superseded: () => CheckUncertainSendResult | null;
  expectedOutcomeIds: Set<string>;
  previousReceipt: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["previousReceipt"];
  snapshotFor: NonNullable<
    ReturnType<typeof readReceiptCheckObservations>
  >["snapshotFor"];
  target: NonNullable<
    ApplicationStepResult<ReturnType<typeof bindReceiptCheckPage>>
  >["target"];
  options: {
    automatic: boolean;
    onScheduleReceiptCheck: (checkAt?: number | null) => void;
  };
  row: Exclude<
    ApplicationStepResult<ReturnType<typeof readReceiptCheckHistory>>,
    { completed: unknown }
  >["row"];
  checkedReceipts: Map<string, SubmissionOutcomeRecord>;
  retainCheckedReceipt: (receipt: SubmissionOutcomeRecord) => void;
  checkedSummary: string | null;
};

export function createReceiptCheckBrowserFlow(
  state: CreateReceiptCheckBrowserFlowInput,
) {
  const {
    buildFacts,
    id,
    job,
    identity,
    usageRecorder,
    browser,
    updateUncertainCheckSiteKey,
    siteProfileFor,
    accountSite,
    profile,
    signal,
    applications,
    searchPreferences,
    deps,
    uncertainSendObservations,
    earlierSend,
    readSendHistory,
    superseded,
    expectedOutcomeIds,
    previousReceipt,
    snapshotFor,
    target,
    options,
    row,
    checkedReceipts,
    retainCheckedReceipt,
  } = state;

  const runCheckFlow = (useRetained: boolean) => {
    const flowFacts = buildFacts(useRetained);
    return withModelUsageContext(
      {
        applicationId: id,
        jobId: job.id,
        siteId: parseUsageSiteId(job.sightings[0]?.sourceId),
      },
      () =>
        withTraceScope({ runId: `${identity.resultId}_check` }, () =>
          usageRecorder.run(() =>
            browser.executeApplicationFlow(
              "target_site",
              {
                ...flowFacts,
                activityLabel: "Checking for an application receipt",
                onApplicationSiteKeyChange: (nextSiteKey) => {
                  updateUncertainCheckSiteKey(id, nextSiteKey);
                },
                prepareApplicationForm: createApplyFormPreparer({
                  siteProfile: siteProfileFor(
                    accountSite,
                    flowFacts.resumeArtifact,
                    profile,
                    signal,
                  ),
                  readApplicationHistory: createApplyHistoryReader(
                    applications,
                    job.company,
                    { includeOpenQuestions: false },
                  ),
                  relatedPostings: job.relatedPostings,
                  executionInput: flowFacts,
                  applicationRecordId: identity.applicationRecordId,
                  searchPreferences,
                  aiClient: deps.aiClient,
                  envelope: null,
                  siteLabel: job.company,
                  uncertainSendObservations,
                  priorUncertainSendIds: earlierSend
                    .filter((send) => !isWaitingSendOutcome(send))
                    .map((send) => send.idempotencyKey),
                  receiptOnly: true,
                  // Only structured results and public employer addresses go on a receipt.
                  // Preserve the attempted form's original answers and uploads.
                  saveAttemptProgress: (progress) => {
                    if (progress.investigations) {
                      state.investigations = progress.investigations.filter(
                        (entry) => entry.channel !== "auxiliary_tab",
                      );
                    }
                  },
                  // Verification-only: never replay or execute a submission press.
                  submitApplication: () =>
                    Promise.resolve({
                      outcome: null,
                      content:
                        "Verification-only check: do not re-submit this application. Inspect the employer site and the person's signed-in mailbox for confirmation of the earlier send, then call record_send_investigation and record_send_outcome for the uncertain sendCallId.",
                    }),
                  recordSendOutcome: createApplicationReceiptReport({
                    signal,
                    deps,
                    identity,
                    readSendHistory,
                    earlierSend,
                    superseded,
                    expectedOutcomeIds,
                    previousReceipt,
                    snapshotFor,
                    target,
                    job,
                    options,
                    get investigations() {
                      return state.investigations;
                    },
                    row,
                    checkedReceipts,
                    retainCheckedReceipt,
                    get checkedSummary() {
                      return state.checkedSummary;
                    },
                    set checkedSummary(value) {
                      state.checkedSummary = value;
                    },
                    applications,
                  }),
                }),
              },
              { signal },
            ),
          ),
        ),
    );
  };
  return { runCheckFlow };
}
