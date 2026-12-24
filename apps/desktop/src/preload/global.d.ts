import type { DesktopResumesBridge } from "./resumes";
import type { DesktopHomeBridge } from "./home";
import type { DesktopActivityBridge } from "./activity";
import type { DesktopNeedsYouBridge } from "./needs-you";
import type { DesktopTrackerBridge } from "./tracker";
import type {
  ApplicationListPage,
  ApplicationListQuery,
  ApplicationRow,
  ApplicationTarget,
  RefillApplicationInput,
  SaveApplicationLetterInput,
  SaveApplicationLetterResult,
  GetJobCoverLetterInput,
  JobCoverLetterState,
  SaveJobCoverLetterInput,
  SaveJobCoverLetterResult,
  DraftJobCoverLetterInput,
  DraftJobCoverLetterResult,
  OpenApplicationResult,
  ReportApplicationSendInput,
  OwnSendReport,
  UndoOwnSendReportResult,
  ResolveUncertainSendInput,
  ReopenConfirmedSendInput,
  ReopenConfirmedSendResult,
  CheckUncertainSendResult,
  ApplicationsForJobsInput,
  ApplicationDetails,
  NeedsYouListQuery,
  NeedsYouPage,
  AnswerNeedsYouInput,
  AnswerNeedsYouResult,
  ApplyJobsInput,
  ApplyJobsQueueResult,
  JobChange,
  ApplicationStoreDemoResult,
} from "@nestor/contracts";
import type {
  DesktopAiBridge,
  DesktopAssistantBridge,
  DesktopBrowserBridge,
  DesktopDailyRunBridge,
  DesktopJobsBridge,
  DesktopProfileWorkflowBridge,
  ApplicationListPage,
  ApplicationListQuery,
  ApplicationStoreDemoResult,
  ApplyJobsInput,
  CandidateAssetDeleteInput,
  CandidateAssetDeleteResult,
  CandidateAssetImportInput,
  CandidateAssetImportResult,
  CandidateAssetListInput,
  CandidateAssetListResult,
  CandidateAssetOpenInput,
  CandidateAssetOpenResult,
  CandidateAssetRestoreInput,
  CandidateAssetRestoreResult,
  CandidateAssetUpdateKindInput,
  CandidateAssetUpdateKindResult,
  CandidateProfile,
  DesktopAssistantBridge,
  DesktopBrowserBridge,
  DesktopContextMenuInput,
  DesktopLiveAssistantBridge,
  DesktopContextMenuResult,
  DesktopPlatformPing,
  LaunchContext,
  DesktopWindowCloseGuardState,
  DesktopWindowCloseRequest,
  DesktopWindowCloseResolution,
  AppearanceTheme,
  DesktopWindowControlsState,
  JobChange,
  JobFinderDiagnosticExportResult,
  JobFinderStartupResetRecoveryFact,
  ResumeImportBenchmarkCase,
  ResumeImportBenchmarkReport,
  ResumeImportBenchmarkRequest,
  ResumeImportRun,
  ApplicationResumeActionResult,
  RevealSavedFileResult,
  WriteClipboardTextResult,
} from "@nestor/contracts";

declare global {
  interface Window {
    nestor: {
      browser: DesktopBrowserBridge;
      assistant: DesktopAssistantBridge;
      jobs: DesktopJobsBridge;
      dailyRun: DesktopDailyRunBridge;
      ai: DesktopAiBridge;
      resumes: DesktopResumesBridge;
      needsYou: DesktopNeedsYouBridge;
      tracker: DesktopTrackerBridge;
      home: DesktopHomeBridge;
      activity: DesktopActivityBridge;
      profileWorkflow: DesktopProfileWorkflowBridge;
      ping: () => Promise<DesktopPlatformPing>;
      /** The first screen is usable; main starts its background services. */
      firstScreenShown: () => void;
      /** Settings and setup state for the first frame. */
      launchContext: () => Promise<LaunchContext>;
      window: {
        close: () => Promise<{ ok: true }>;
        showContextMenu: (
          input: DesktopContextMenuInput,
        ) => Promise<DesktopContextMenuResult>;
        getControlsState: () => Promise<DesktopWindowControlsState>;
        onControlsStateChange: (
          listener: (state: DesktopWindowControlsState) => void,
        ) => () => void;
        setTheme: (theme: AppearanceTheme) => Promise<void>;
        minimize: () => Promise<DesktopWindowControlsState>;
        toggleMaximize: () => Promise<DesktopWindowControlsState>;
        setCloseGuardState: (
          input: DesktopWindowCloseGuardState,
        ) => Promise<{ ok: true }>;
        resolveCloseRequest: (
          input: DesktopWindowCloseResolution,
        ) => Promise<{ ok: true }>;
        onCloseRequest: (
          listener: (request: DesktopWindowCloseRequest) => void,
        ) => () => void;
      };
      liveAssistant: DesktopLiveAssistantBridge;
      jobFinder: {
        applyJobs: (input: ApplyJobsInput) => Promise<ApplyJobsQueueResult>;
        listApplications: (
          input?: ApplicationListQuery,
        ) => Promise<ApplicationListPage>;
        applicationsForJobs: (
          input: ApplicationsForJobsInput,
        ) => Promise<ApplicationRow[]>;
        getApplicationDetails: (
          input: ApplicationTarget,
        ) => Promise<ApplicationDetails | null>;
        previewApplicationResume: (
          input: ApplicationTarget,
        ) => Promise<Uint8Array | null>;
        openApplicationResume: (
          input: ApplicationTarget,
        ) => Promise<ApplicationResumeActionResult>;
        revealApplicationResume: (
          input: ApplicationTarget,
        ) => Promise<ApplicationResumeActionResult>;
        openApplication: (
          input: ApplicationTarget,
        ) => Promise<OpenApplicationResult>;
        sendApplication: (input: ApplicationTarget) => Promise<boolean>;
        retryApplication: (input: ApplicationTarget) => Promise<boolean>;
        refillApplication: (input: RefillApplicationInput) => Promise<boolean>;
        /** Saves the person's letter for an unsent application; starts no fill or send. */
        saveApplicationLetter: (
          input: SaveApplicationLetterInput,
        ) => Promise<SaveApplicationLetterResult>;
        /** The job's own letter from Shortlisted; null until one is saved. */
        getJobCoverLetter: (
          input: GetJobCoverLetterInput,
        ) => Promise<JobCoverLetterState>;
        /** Saves the person's words as the job's letter; starts no fill or send. */
        saveJobCoverLetter: (
          input: SaveJobCoverLetterInput,
        ) => Promise<SaveJobCoverLetterResult>;
        /** Has Job Finder write the job's letter and keeps it as the job's letter. */
        draftJobCoverLetter: (
          input: DraftJobCoverLetterInput,
        ) => Promise<DraftJobCoverLetterResult>;
        reportApplicationSend: (
          input: ReportApplicationSendInput,
        ) => Promise<boolean>;
        /** Whether the person's own "sent" report can still be taken back. */
        ownSendReport: (input: ApplicationTarget) => Promise<OwnSendReport>;
        /** Takes that report back; the application returns to where it was. */
        undoOwnSendReport: (
          input: ApplicationTarget,
        ) => Promise<UndoOwnSendReportResult>;
        stopApplication: (input: ApplicationTarget) => Promise<boolean>;
        resolveUncertainSend: (
          input: ResolveUncertainSendInput,
        ) => Promise<boolean>;
        reopenConfirmedSend: (
          input: ReopenConfirmedSendInput,
        ) => Promise<ReopenConfirmedSendResult>;
        checkUncertainSend: (
          input: ApplicationTarget,
        ) => Promise<CheckUncertainSendResult>;
        listNeedsYou: (input?: NeedsYouListQuery) => Promise<NeedsYouPage>;
        answerNeedsYou: (
          input: AnswerNeedsYouInput,
        ) => Promise<AnswerNeedsYouResult>;
        onApplicationsChange: (
          listener: (change: JobChange) => void,
        ) => () => void;
        onOpenRoute: (listener: (route: string) => void) => () => void;
        listCandidateAssets: (
          input?: CandidateAssetListInput,
        ) => Promise<CandidateAssetListResult>;
        importCandidateAsset: (
          input: CandidateAssetImportInput,
        ) => Promise<CandidateAssetImportResult>;
        deleteCandidateAsset: (
          input: CandidateAssetDeleteInput,
        ) => Promise<CandidateAssetDeleteResult>;
        openCandidateAsset: (
          input: CandidateAssetOpenInput,
        ) => Promise<CandidateAssetOpenResult>;
        restoreCandidateAsset: (
          input: CandidateAssetRestoreInput,
        ) => Promise<CandidateAssetRestoreResult>;
        updateCandidateAssetKind: (
          input: CandidateAssetUpdateKindInput,
        ) => Promise<CandidateAssetUpdateKindResult>;
        exportDiagnostics: () => Promise<JobFinderDiagnosticExportResult>;
        resetWorkspace: () => Promise<void>;
        getStartupResetRecovery: () => Promise<JobFinderStartupResetRecoveryFact>;
        revealSavedFile: (path: string) => Promise<RevealSavedFileResult>;
        writeClipboardText: (text: string) => Promise<WriteClipboardTextResult>;
        test?: {
          loadApplicationsStoreDemo: (input: {
            sourceUrl: string;
            trackApplications?: boolean;
          }) => Promise<ApplicationStoreDemoResult>;
          getSystemThemeOverride: () => "dark" | "light" | null;
          setSystemThemeOverride: (
            theme: "dark" | "light" | null,
          ) => Promise<{ ok: true }>;
          runResumeImportBenchmark: (
            input?: Partial<ResumeImportBenchmarkRequest>,
          ) => Promise<ResumeImportBenchmarkReport>;
          getResumeImportBenchmarkCases: () => Promise<
            readonly ResumeImportBenchmarkCase[]
          >;
          importResumeFromPath: (
            sourcePath: string | { sourcePath: string; useVision?: boolean },
          ) => Promise<{
            profile: CandidateProfile;
            latestResumeImportRun: ResumeImportRun | null;
          }>;
        };
      };
    };
  }
}

export {};
