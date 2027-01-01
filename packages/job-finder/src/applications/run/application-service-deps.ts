import type { JobFinderAiClient } from "@nestor/ai-providers";
import type { AiAccessWatch } from "../../shared/ai-access-watch";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import type {
  ApplicationAuthorityEnvelope,
  ApplicationAutomationMode,
  ApplicationResumeArtifact,
  ApplicationRow,
  CandidateProfile,
  JobDetail,
  JobFinderSettings,
  JobSearchPreferences,
  NeedsYouTask,
  ReadDiscoveryPostingPage,
  SourceInstructionArtifact,
} from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { JobStore, SendGuards } from "@nestor/db/job-store";
import type { SubmitPreparedApplicationRepository } from "../../applying/sending/apply-submission-handoff";
import type {
  CandidateAssetResolver,
  JobFinderDocumentManager,
} from "../../shared/workspace-service-contracts";

export interface ApplicationServiceDeps {
  /** Whether the AI account lets calls through; the app's own by default. */
  aiAccess?: AiAccessWatch;
  /**
   * The platform's own network reading (Electron's `net.isOnline()` on
   * desktop, the same signal Chromium uses to fail page loads with
   * ERR_INTERNET_DISCONNECTED). While it reports no network the queue waits
   * instead of claiming, and an attempt that failed before any send while it
   * reported none goes back in the queue. Without it nothing waits.
   */
  connectivity?: { isOnline(): boolean };
  jobs: JobStore;
  applications: ApplicationStore;
  browser: BrowserSessionRuntime;
  aiClient: JobFinderAiClient;
  documentManager: JobFinderDocumentManager;
  candidateAssets?: CandidateAssetResolver;
  authorityRepository: SubmitPreparedApplicationRepository &
    Pick<
      SendGuards,
      | "listApplicationAuthorityEnvelopes"
      | "getApplicationAuthorityEnvelope"
      | "commitApplicationAuthorityEnvelope"
      | "replaceApplicationAuthorityEnvelope"
    > &
    Partial<Pick<SendGuards, "listSubmissionIdempotencyRecords">>;
  readInputs(): Promise<{
    profile: CandidateProfile;
    settings: JobFinderSettings;
    searchPreferences: JobSearchPreferences;
    sourceInstructionArtifacts?: readonly SourceInstructionArtifact[];
  }>;
  isPaused(): Promise<boolean>;
  isHoldingCurrent(): Promise<boolean>;
  /**
   * Waits for the browser host / CDP target to be ready before claiming the
   * first queued or resumed application after startup. Only called when
   * claimable work exists, so idle startup never opens the browser.
   */
  waitForBrowserReady?(): Promise<void>;
  /** Optional HTTP reader for direct structured ATS JSON verification (defaults to createHttpPageReader). */
  readHttpPage?: ReadDiscoveryPostingPage;
  authorizeSending(input: {
    application: ApplicationRow;
    artifact: ApplicationResumeArtifact;
    job: JobDetail;
    signal: AbortSignal;
    personClicked?: boolean;
  }): Promise<ApplicationAuthorityEnvelope | null>;
  concurrency?: number | (() => number);
  instructionMode?(input: {
    conversationId: string;
    jobId: number;
    mode: ApplicationAutomationMode;
  }): Promise<ApplicationAutomationMode | null>;
  /** Bind a retained handoff, or reopen its own page if the tab was lost. */
  presentAccessPage?(input: {
    application: ApplicationRow;
    pageKey: string;
    task: NeedsYouTask;
    reopenUrl?: string;
  }): void;
  claimReopenedAccessPage?(
    application: ApplicationRow,
    taskId: number,
    owner: string,
  ): Promise<boolean>;
  onError?: (error: unknown) => void;
  /**
   * The person's own Send went through and the site confirmed it. Called just
   * before the form's page (bound under `pageKey`) closes.
   */
  onPersonSent?(sent: {
    applicationId: number;
    jobId: number;
    company: string;
    title: string;
    pageKey: string;
  }): void;
}
