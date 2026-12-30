import type { resolveSendResume } from "../applying/verified-upload-receipts";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ApplicationAttemptProgress,
  ApplicationResumeArtifact,
  ApplicationRow,
  ApplyExecutionResult,
  CandidateProfile,
  JobDetail,
  JobSearchPreferences,
  JobSite,
  JobSiteProfileReport,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore } from "@nestor/db/job-store";
import type { originalProfileResume } from "../applying/agent-application-preparation";
import type { runApplicationSubmissionRuntime } from "../applying/application-submission-runtime";
import { type ApplicationSubmissionRuntimeInput } from "../applying/application-submission-runtime";
import type { ApplicationServiceDeps } from "./application-service-deps";
import type { readApplicationLinkedAnswers } from "./application-linked-answers";
import { type ApplicationStepResult } from "./application-step-runner";
import type { readApplicationAdmission } from "./application-admission";
import type { loadApplicationRunResume } from "./application-run-resume";
import type { loadApplicationRunSettings } from "./application-run-settings";
import type { continueApplicationPage } from "./application-page-continuation";
import type { readApplicationRunAttachments } from "./application-run-attachments";
import type { readApplicationRunHistory } from "./application-run-history";
import type { buildApplicationFlowInput } from "./application-flow-input";
import type { trackApplicationPresses } from "./application-run-press-tracking";
import type { createFormProgressWriter } from "./application-form-progress";
import type { buildRetainedPagePolicy } from "./application-retained-page-policy";
import type { wrapApplicationFlowUsage } from "./application-flow-usage";
import type { trackApplicationMailboxEvidence } from "./application-mailbox-evidence";
import type { createPrePressReview } from "./application-pre-press-review";
import type { createPressSnapshotWriter } from "./application-press-snapshots";
import type { createConfirmedWorkWriter } from "./application-confirmed-work";
import type {
  createSendState,
  createFormProgress,
} from "./application-attempt-state";

export type ExecuteApplicationFormInput = {
  executeApplicationFlow: NonNullable<
    ReturnType<typeof wrapApplicationFlowUsage>
  >["executeApplicationFlow"];
  facts: NonNullable<ReturnType<typeof buildApplicationFlowInput>>["facts"];
  updateActiveSiteKey: (
    id: number,
    attempt: number,
    nextSiteKey: string | null,
  ) => void;
  row: ApplicationRow;
  shouldRetainFailedApplicationPage: NonNullable<
    ReturnType<typeof buildRetainedPagePolicy>
  >["shouldRetainFailedApplicationPage"];
  canReclaimWaitingPage: NonNullable<
    ReturnType<typeof buildRetainedPagePolicy>
  >["canReclaimWaitingPage"];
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
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["accountSite"];
  artifact: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["artifact"];
  profile: NonNullable<ReturnType<typeof readApplicationAdmission>>["profile"];
  signal: AbortSignal;
  applications: ApplicationStore;
  job: JobDetail;
  captureMailboxProvenance: NonNullable<
    ReturnType<typeof trackApplicationMailboxEvidence>
  >["captureMailboxProvenance"];
  persistProgressAndConfirmedUsage: NonNullable<
    ReturnType<typeof createConfirmedWorkWriter>
  >["persistProgressAndConfirmedUsage"];
  initialAnswers: NonNullable<
    ReturnType<typeof readApplicationLinkedAnswers>
  >["initialAnswers"];
  origin: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["origin"];
  earlierQuestionAnswers: (
    | {
        prompt: string;
        answer: string;
        options: string[];
        siteOrigin: string;
        country: string;
        savedAt: number;
        withdrawnAt: number;
      }
    | {
        correctedAt?: number;
        prompt: string;
        answer: string;
        options: string[];
        siteOrigin: string;
        country: string;
        savedAt: number;
        withdrawnAt?: never;
      }
  )[];
  openQuestions: ReturnType<ApplicationStore["needsYou"]["openFactQuestions"]>;
  previousQuestions: Map<string, ApplyExecutionResult["questions"][number]>;
  previous: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["previous"];
  describeForRun: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["describeForRun"];
  pickerAttemptsAfterAnswers: (
    row: ApplicationRow,
    execution: ApplyExecutionResult,
  ) => ApplyExecutionResult["pickerAttempts"];
  identity: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["identity"];
  searchPreferences: JobSearchPreferences;
  deps: ApplicationServiceDeps;
  envelope: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["envelope"];
  employerWeeklyLimit: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["employerWeeklyLimit"];
  earlyPacing: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["earlyPacing"];
  earlySiteCooldown: NonNullable<
    ReturnType<typeof readApplicationAdmission>
  >["earlySiteCooldown"];
  runSettings: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["runSettings"];
  confirmedUploadFields: (row: ApplicationRow) => string[];
  retainedReview: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["retainedReview"];
  verifiedUploadReceipts: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["verifiedUploadReceipts"];
  earlierAttemptProgress: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["earlierAttemptProgress"];
  uncertainSendIds: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["uncertainSendIds"];
  sendFacts: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["sendFacts"];
  uncertainSendObservations: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["uncertainSendObservations"];
  reportedNonDeliveries: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["reportedNonDeliveries"];
  earlierSend: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["earlierSend"];
  priorWaitingSend: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["priorWaitingSend"];
  saveProgress: NonNullable<
    ReturnType<typeof createFormProgressWriter>
  >["saveProgress"];
  priorWaitingReceipt: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["priorWaitingReceipt"];
  snapshotFor: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["snapshotFor"];
  sendSnapshots: Map<
    string,
    NonNullable<ApplicationAttemptProgress["sends"]>[number]
  >;
  formProgress: ReturnType<typeof createFormProgress>;
  preparedSnapshot: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunResume>>
  >["preparedSnapshot"];
  keptPage: NonNullable<
    ApplicationStepResult<ReturnType<typeof continueApplicationPage>>
  >["keptPage"];
  earlierStep:
    | NonNullable<ApplyExecutionResult["stepReceipts"]>[number]
    | undefined;
  preparedSnapshotProbe: NonNullable<
    ApplicationStepResult<ReturnType<typeof continueApplicationPage>>
  >["preparedSnapshotProbe"];
  answerDependencies: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["answerDependencies"];
  jobs: JobStore;
  readLinkedAnswers: NonNullable<
    ReturnType<typeof readApplicationLinkedAnswers>
  >["readLinkedAnswers"];
  reviewForPress: NonNullable<
    ReturnType<typeof createPrePressReview>
  >["reviewForPress"];
  resumeForPress: (
    row: ApplicationRow,
    artifact: ApplicationResumeArtifact,
    attachments: Parameters<typeof resolveSendResume>[1],
  ) => {
    version: ReturnType<typeof resolveSendResume>["version"];
    loadBytes: () => Promise<Uint8Array>;
  };
  matchesCurrentApprovedAggressive: (
    jobId: number,
    candidate: Pick<
      ApplicationResumeArtifact,
      "level" | "approvedAt" | "sha256" | "filePath" | "exportArtifactId"
    > | null,
  ) => boolean;
  browser: BrowserSessionRuntime;
  mode: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["mode"];
  openPresses: NonNullable<
    ReturnType<typeof trackApplicationPresses>
  >["openPresses"];
  recordPrePressSnapshot: NonNullable<
    ReturnType<typeof createPressSnapshotWriter>
  >["recordPrePressSnapshot"];
  submitOnObservedForm: (
    input: ApplicationSubmissionRuntimeInput,
  ) => ReturnType<typeof runApplicationSubmissionRuntime>;
  recordSendPress: NonNullable<
    ReturnType<typeof createPressSnapshotWriter>
  >["recordSendPress"];
  offline: () => boolean;
  lostNetwork: Set<number>;
  retainSend: NonNullable<
    ReturnType<typeof trackApplicationPresses>
  >["retainSend"];
  persistConfirmedSubmissionDetails: NonNullable<
    ReturnType<typeof createConfirmedWorkWriter>
  >["persistConfirmedSubmissionDetails"];
  durableEvidenceOptions: NonNullable<
    ReturnType<typeof trackApplicationMailboxEvidence>
  >["durableEvidenceOptions"];
  scheduledCheckSendIds: NonNullable<
    ReturnType<typeof trackApplicationPresses>
  >["scheduledCheckSendIds"];
  readSendHistory: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunHistory>>
  >["readSendHistory"];
  target: NonNullable<
    ApplicationStepResult<ReturnType<typeof loadApplicationRunSettings>>
  >["target"];
  earlierReview: NonNullable<
    ApplicationStepResult<ReturnType<typeof readApplicationRunAttachments>>
  >["earlierReview"];
  sendState: ReturnType<typeof createSendState>;
  persistReviewUploadReceipts: NonNullable<
    ReturnType<typeof createFormProgressWriter>
  >["persistReviewUploadReceipts"];
  handoffReview: NonNullable<
    ReturnType<typeof createFormProgressWriter>
  >["handoffReview"];
  settleOpenPresses: NonNullable<
    ReturnType<typeof trackApplicationPresses>
  >["settleOpenPresses"];
};
