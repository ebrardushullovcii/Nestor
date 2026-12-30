import { createModelUsageRecorder } from "@nestor/ai-providers";
import { selectPreferredSendOutcome } from "./uncertain-send-settlement";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ApplicationAttemptProgress,
  ApplicationResumeArtifact,
  ApplicationRow,
  CandidateProfile,
  CheckUncertainSendResult,
  JobDetail,
  JobSite,
  JobSiteProfileReport,
  SubmissionOutcomeRecord,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import type { originalProfileResume } from "../applying/agent-application-preparation";
import type { ApplicationServiceDeps } from "./application-service-deps";
import type { createLifecycleState } from "./application-workers";
import { readReceiptCheckObservations } from "./application-receipt-handoff";
import { waitFor, runApplicationSteps } from "./application-step-runner";
import { readReceiptCheckHistory } from "./receipt-check-history";
import { readReceiptCheckInputs } from "./receipt-check-inputs";
import { bindReceiptCheckPage } from "./receipt-check-page";
import { readReceiptCheckInstructions } from "./receipt-check-instructions";
import { buildReceiptCheckFlowInput } from "./receipt-check-flow-input";
import { createReceiptCheckBrowserFlow } from "./receipt-check-browser-flow";
import { runReceiptCheckBrowserFlow } from "./receipt-check-browser-retry";
import { finishReceiptCheckInvestigation } from "./receipt-check-finalization";

type CreateUncertainSendInvestigationInput = {
  applications: ApplicationStore;
  deps: ApplicationServiceDeps;
  jobs: JobStore;
  resolveResumeArtifactForCheck: (
    row: ApplicationRow,
    profile: CandidateProfile,
  ) => Promise<ApplicationResumeArtifact | null>;
  browser: BrowserSessionRuntime;
  findLiveRetainedAttempt: (
    row: Pick<ApplicationRow, "id" | "attempt">,
    work: ReturnType<ApplicationStore["getWork"]>,
    maxAttempt?: number,
  ) => Promise<number | null>;
  sourceFor: (job: JobDetail) => JobSite | null;
  accountSiteFor: (job: JobDetail, sighted: JobSite | null) => JobSite | null;
  listingDiscovery: (job: JobDetail) => { label: string; url: string };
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
  closePage: (id: number, attempt: number) => Promise<void>;
  onError: (error: unknown) => void;
  lifecycleState: ReturnType<typeof createLifecycleState>;
};

type ReceiptCheckOptions = {
  automatic: boolean;
  onScheduleReceiptCheck: (checkAt?: number | null) => void;
};
export function createUncertainSendInvestigation(
  ports: CreateUncertainSendInvestigationInput,
) {
  return {
    runCheckUncertainSend(
      this: void,
      id: number,
      signal: AbortSignal,
      options: ReceiptCheckOptions,
    ): Promise<CheckUncertainSendResult> {
      return runApplicationSteps(
        checkUncertainSendSteps(ports, id, signal, options),
      );
    },
  };
}
function* prepareReceiptInvestigation(
  ports: CreateUncertainSendInvestigationInput,
  id: number,
) {
  const {
    applications,
    deps,
    jobs,
    lifecycleState,
    resolveResumeArtifactForCheck,
    browser,
    findLiveRetainedAttempt,
    sourceFor,
    accountSiteFor,
    listingDiscovery,
  } = ports;
  const history = yield* readReceiptCheckHistory({ applications, id, deps });
  if (history.completed !== undefined) return { completed: history.completed };

  const inputs = yield* readReceiptCheckInputs({
    jobs,
    ...history,
    get browserReady() {
      return lifecycleState.browserReady;
    },
    set browserReady(value) {
      lifecycleState.browserReady = value;
    },
    deps,
    resolveResumeArtifactForCheck,
  });
  if (inputs.completed !== undefined)
    return { completed: inputs.completed as CheckUncertainSendResult };

  const {
    work,
    target,
    origin,
    allowedOrigins,
    addAllowedOrigin,
    retainedAttempt,
    retainedKey,
    usedRetainedPage: canUseRetainedPage,
    retainedUrl,
  } = yield* bindReceiptCheckPage({
    applications,
    ...history,
    job: inputs.job,
    browser,
    findLiveRetainedAttempt,
  });
  const usedRetainedPage = canUseRetainedPage;
  const observations = readReceiptCheckObservations({
    applications,
    ...history,
    addAllowedOrigin,
  });
  const instructions = yield* readReceiptCheckInstructions({
    sourceFor,
    ...inputs,
    accountSiteFor,
    ...history,
    deps,
    origin,
    allowedOrigins,
    snapshotFor: observations.snapshotFor,
    work,
  });
  const flowInput = buildReceiptCheckFlowInput({
    ...inputs,
    ...history,
    instructions: instructions.instructions,
    listingDiscovery,
    retainedKey,
    retainedUrl,
    work,
    target,
    deps,
    allowedOrigins,
    applications,
  });

  return {
    history,
    inputs,
    retainedAttempt,
    retainedKey,
    usedRetainedPage,
    observations,
    instructions,
    flowInput,
    target,
  };
}
function* checkUncertainSendSteps(
  ports: CreateUncertainSendInvestigationInput,
  id: number,
  signal: AbortSignal,
  options: ReceiptCheckOptions,
): Generator<unknown, CheckUncertainSendResult, unknown> {
  const {
    applications,
    jobs,
    deps,
    browser,
    updateUncertainCheckSiteKey,
    siteProfileFor,
    closePage,
    onError,
  } = ports;
  const prepared = yield* prepareReceiptInvestigation(ports, id);
  if (prepared.completed !== undefined) return prepared.completed;
  const {
    history,
    inputs,
    retainedAttempt,
    observations,
    instructions,
    flowInput,
    target,
  } = prepared;
  let { usedRetainedPage } = prepared;
  const checkedReceipts = new Map<string, SubmissionOutcomeRecord>();
  // The desktop may settle the ledger directly while a check is still
  // running. Continue from the revisions we read or wrote ourselves, never
  // rebase a late tool call on another actor's delivery report.
  const expectedOutcomeIds = new Set(
    history.before.all.map((entry) => entry.id),
  );
  if (history.previousReceipt)
    expectedOutcomeIds.add(history.previousReceipt.id);
  const superseded = (): CheckUncertainSendResult | null => {
    const current = applications.getApplication(id);
    const receipt = current && applications.getSubmissionReceipt(id);
    if (
      current?.attempt === history.row.attempt &&
      current.state !== "queued" &&
      (receipt?.id === history.previousReceipt?.id ||
        (receipt &&
          checkedReceipts.get(receipt.idempotencyKey)?.id === receipt.id))
    )
      return null;
    return {
      checked: false,
      state: current?.state ?? null,
      outcome: receipt?.outcome ?? null,
      summary: null,
    };
  };
  let investigations: NonNullable<
    ApplicationAttemptProgress["investigations"]
  > = [];
  let checkedReceipt: SubmissionOutcomeRecord | null = null;
  let checkedSummary: string | null = null;
  const retainCheckedReceipt = (receipt: SubmissionOutcomeRecord) => {
    expectedOutcomeIds.add(receipt.id);
    checkedReceipts.set(receipt.idempotencyKey, receipt);
    checkedReceipt = selectPreferredSendOutcome([...checkedReceipts.values()]);
  };
  signal.throwIfAborted();
  const usageRecorder = createModelUsageRecorder();
  const isDetachedPreparedPageError = (error: unknown) =>
    error instanceof Error &&
    /exact prepared application page is no longer open|prepared application page was closed/iu.test(
      error.message,
    );
  const { runCheckFlow } = createReceiptCheckBrowserFlow({
    buildFacts: flowInput.buildFacts,
    id,
    ...inputs,
    ...history,
    usageRecorder,
    browser,
    updateUncertainCheckSiteKey,
    siteProfileFor,
    accountSite: instructions.accountSite,
    signal,
    applications,
    deps,
    ...observations,
    get investigations() {
      return investigations;
    },
    set investigations(value) {
      investigations = value;
    },
    superseded,
    expectedOutcomeIds,
    target,
    options,
    checkedReceipts,
    retainCheckedReceipt,
    get checkedSummary() {
      return checkedSummary;
    },
    set checkedSummary(value) {
      checkedSummary = value;
    },
  });
  try {
    const { result } = yield* runReceiptCheckBrowserFlow({
      runCheckFlow,
      get usedRetainedPage() {
        return usedRetainedPage;
      },
      set usedRetainedPage(value) {
        usedRetainedPage = value;
      },
      isDetachedPreparedPageError,
      signal,
      get checkedReceipt() {
        return checkedReceipt;
      },
      superseded,
    });
    return yield* finishReceiptCheckInvestigation({
      signal,
      checkedSummary,
      result,
      ...history,
      superseded,
      checkedReceipt,
      jobs,
      applications,
      id,
      usedRetainedPage,
      retainedAttempt,
      closePage,
      onError,
    });
  } finally {
    if (!usedRetainedPage) {
      yield* waitFor(
        browser
          .releaseApplicationPageBinding?.("target_site", flowInput.checkKey)
          .catch(onError),
      );
    }
  }
}
