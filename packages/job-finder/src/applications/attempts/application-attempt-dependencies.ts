import type { ReadyApplicationSend } from "../send-records/application-ready-send";
import type { resolveSendResume } from "../../applying/documents/verified-upload-receipts";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ApplicationAutomationMode,
  ApplicationResumeArtifact,
  ApplicationReviewCard,
  ApplicationRow,
  ApplyExecutionResult,
  CandidateProfile,
  JobDetail,
  JobSite,
  JobSiteProfileReport,
  ReadDiscoveryPostingPage,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createResumeStore } from "@nestor/db/job-store";
import { type JobStore, type ResumeWriteLease } from "@nestor/db/job-store";
import type { originalProfileResume } from "../../applying/preparation/agent-application-preparation";
import type { runApplicationSubmissionRuntime } from "../../applying/sending/application-submission-runtime";
import { type ApplicationSubmissionRuntimeInput } from "../../applying/sending/application-submission-runtime";
import type { ApplicationServiceDeps } from "../admission/application-service-deps";
import type { createApplicationWorkers } from "../queue/application-workers";

export type ApplicationAttemptDependencies = {
  jobs: JobStore;
  resumes: ReturnType<typeof createResumeStore>;
  deps: ApplicationServiceDeps;
  applications: ApplicationStore;
  browser: BrowserSessionRuntime;
  getHttpPageReader: () => ReadDiscoveryPostingPage;
  current: (row: ApplicationRow) => boolean;
  waiting: Map<number, number>;
  activeWriteLeases: Map<number, ResumeWriteLease>;
  matchesCurrentApprovedAggressive: (
    jobId: number,
    candidate: Pick<
      ApplicationResumeArtifact,
      "level" | "approvedAt" | "sha256" | "filePath" | "exportArtifactId"
    > | null,
  ) => boolean;
  activeRunState: ReturnType<typeof createApplicationWorkers>["activeRunState"];
  modeFor: (row: ApplicationRow) => Promise<ApplicationAutomationMode | null>;
  sourceFor: (job: JobDetail) => JobSite | null;
  accountSiteFor: (job: JobDetail, sighted: JobSite | null) => JobSite | null;
  listingDiscovery: (job: JobDetail) => { label: string; url: string };
  onError: (error: unknown) => void;
  observeModelWait: <T>(
    row: { id: number; attempt: number },
    work: () => Promise<T>,
  ) => Promise<T>;
  updateActiveSiteKey: (
    id: number,
    attempt: number,
    nextSiteKey: string | null,
  ) => void;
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
  pickerAttemptsAfterAnswers: (
    row: ApplicationRow,
    execution: ApplyExecutionResult,
  ) => ApplyExecutionResult["pickerAttempts"];
  confirmedUploadFields: (row: ApplicationRow) => string[];
  resumeForPress: (
    row: ApplicationRow,
    artifact: ApplicationResumeArtifact,
    attachments: Parameters<typeof resolveSendResume>[1],
  ) => {
    version: ReturnType<typeof resolveSendResume>["version"];
    loadBytes: () => Promise<Uint8Array>;
  };
  submitOnObservedForm: (
    input: ApplicationSubmissionRuntimeInput,
  ) => ReturnType<typeof runApplicationSubmissionRuntime>;
  offline: () => boolean;
  lostNetwork: Set<number>;
  closeAllPages: (id: number, maxAttempt: number) => Promise<void>;
  planLateReceiptCheck: (row: ApplicationRow) => void;
  closePage: (id: number, attempt: number) => Promise<void>;
  parkRejectedRequest: (row: ApplicationRow) => void;
  requeueAfterNetworkLoss: (
    row: ApplicationRow,
    signal: AbortSignal,
  ) => Promise<boolean>;
  uploadRepaired: (
    row: ApplicationRow,
    result: ApplyExecutionResult,
    review: ApplicationReviewCard | null,
  ) => boolean;
  showAccessPage: (row: ApplicationRow) => Promise<void>;
  send: (input: ReadyApplicationSend) => Promise<void>;
  leaveForPerson: (row: ApplicationRow, reason?: string) => Promise<void>;
};
