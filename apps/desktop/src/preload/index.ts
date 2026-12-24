import { createResumesBridge } from "./resumes";
import { createHomeBridge } from "./home";
import { createProfileWorkflowBridge } from "./profile-workflow";
import { createActivityBridge } from "./activity";
import { createNeedsYouBridge } from "./needs-you";
import { createTrackerBridge } from "./tracker";
import { createDailyRunBridge } from "./daily-run";
import { createAiBridge } from "./ai-settings";
import { createLiveAssistantBridge } from "./live-assistant";
import type {
  AnswerNeedsYouInput,
  AnswerNeedsYouResult,
  ApplicationDetails,
  ApplicationListPage,
  ApplicationListQuery,
  ApplicationRow,
  ApplicationStoreDemoResult,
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
  ApplyJobsInput,
  ApplyJobsQueueResult,
  JobChange,
  NeedsYouListQuery,
  NeedsYouPage,
} from "@nestor/contracts";
import {
  contextBridge,
  ipcRenderer as nativeIpcRenderer,
  webUtils,
} from "electron";
import { browserBridge } from "./browser";
import { createAssistantBridge } from "./assistant";
import { createJobsBridge } from "./jobs";
import type {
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
  DesktopPlatformPing,
  DesktopContextMenuInput,
  DesktopContextMenuResult,
  DesktopWindowCloseGuardState,
  DesktopWindowCloseResolution,
  DesktopWindowCloseRequest,
  AppearanceTheme,
  DesktopWindowControlsState,
  JobFinderDiagnosticExportResult,
  ResumeImportBenchmarkReport,
  ResumeImportBenchmarkCase,
  ResumeImportBenchmarkRequest,
  ResumeImportRun,
  ApplicationResumeActionResult,
  RevealSavedFileResult,
  WriteClipboardTextResult,
  LaunchContext,
} from "@nestor/contracts";
import { LAUNCH_CONTEXT_CHANNEL } from "@nestor/contracts";
import { SYSTEM_THEME_CHANGE_EVENT } from "../shared/system-theme";
import type { JobFinderStartupResetRecoveryFact } from "@nestor/contracts";

const testApiEnabled =
  process.env.NESTOR_ENABLE_TEST_API === "1" ||
  process.env.NESTOR_ENABLE_TEST_API === "true";
const configuredSystemThemeOverride =
  process.env.NESTOR_TEST_SYSTEM_THEME === "dark" ||
  process.env.NESTOR_TEST_SYSTEM_THEME === "light"
    ? process.env.NESTOR_TEST_SYSTEM_THEME
    : null;
let currentSystemThemeOverride: "dark" | "light" | null =
  configuredSystemThemeOverride;

let jobFinderRoutesReadyPromise: Promise<void> | null = null;
let jobFinderAssetRoutesReadyPromise: Promise<void> | null = null;
let liveAssistantRoutesReadyPromise: Promise<void> | null = null;

function isDeferredFeatureChannel(channel: unknown): channel is string {
  return (
    typeof channel === "string" &&
    (channel.startsWith("job-finder:") || channel.startsWith("live-assistant:"))
  );
}

function ensureFeatureRoutesReady(channel: string): Promise<void> {
  if (channel.startsWith("job-finder:")) {
    if (channel.startsWith("job-finder:candidate-assets:")) {
      jobFinderAssetRoutesReadyPromise ??= nativeIpcRenderer
        .invoke("system:job-finder-asset-routes-ready")
        .then(() => undefined);
      return jobFinderAssetRoutesReadyPromise;
    }
    jobFinderRoutesReadyPromise ??= nativeIpcRenderer
      .invoke("system:job-finder-routes-ready")
      .then(() => undefined);
    return jobFinderRoutesReadyPromise;
  }

  liveAssistantRoutesReadyPromise ??= nativeIpcRenderer
    .invoke("system:live-assistant-routes-ready")
    .then(() => undefined);
  return liveAssistantRoutesReadyPromise;
}

// Keep the public bridge implementation unchanged while serializing all
// feature IPC calls behind the deferred main-process route graph. System and
// window calls remain immediate so the shell can render while the graph is
// loading. Binding non-invoke methods preserves Electron's receiver contract.
const ipcRenderer = new Proxy(nativeIpcRenderer, {
  get(target, property, receiver) {
    if (property === "invoke") {
      return (channel: string, ...args: unknown[]) => {
        const invoke = target.invoke.bind(target);
        return isDeferredFeatureChannel(channel)
          ? ensureFeatureRoutesReady(channel).then(() =>
              invoke(channel, ...args),
            )
          : invoke(channel, ...args);
      };
    }

    if (property === "send") {
      return (channel: string, ...args: unknown[]) => {
        const send = target.send.bind(target);
        if (!isDeferredFeatureChannel(channel)) {
          return send(channel, ...args);
        }

        void ensureFeatureRoutesReady(channel).then(() =>
          send(channel, ...args),
        );
      };
    }

    const value: unknown = Reflect.get(target, property, receiver);
    if (typeof value === "function") {
      return (value as (...args: unknown[]) => unknown).bind(target);
    }
    return value;
  },
});

function applySystemThemeOverride(theme: "dark" | "light" | null) {
  currentSystemThemeOverride = theme;

  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(SYSTEM_THEME_CHANGE_EVENT));
  }
}

const assistantBridge = createAssistantBridge({
  // Deferred like every job-finder channel: calls wait for the routes.
  invoke: (channel, ...args) =>
    ipcRenderer.invoke(channel, ...args) as Promise<unknown>,
  on: (channel, listener) => {
    nativeIpcRenderer.on(channel, listener);
  },
  removeListener: (channel, listener) => {
    nativeIpcRenderer.removeListener(channel, listener);
  },
  pathForFile: (file) => webUtils.getPathForFile(file),
});

const jobsBridge = createJobsBridge({
  invoke: (channel, ...args) =>
    nativeIpcRenderer.invoke(channel, ...args) as Promise<unknown>,
  on: (channel, listener) => {
    nativeIpcRenderer.on(channel, listener);
  },
  removeListener: (channel, listener) => {
    nativeIpcRenderer.removeListener(channel, listener);
  },
});

const dailyRunBridge = createDailyRunBridge({
  invoke: (channel, ...args) =>
    nativeIpcRenderer.invoke(channel, ...args) as Promise<unknown>,
  on: (channel, listener) => {
    nativeIpcRenderer.on(channel, listener);
  },
  removeListener: (channel, listener) => {
    nativeIpcRenderer.removeListener(channel, listener);
  },
});

const aiBridge = createAiBridge({
  invoke: (channel, ...args) =>
    nativeIpcRenderer.invoke(channel, ...args) as Promise<unknown>,
});

const desktopApi = {
  browser: browserBridge,
  assistant: assistantBridge,
  jobs: jobsBridge,
  dailyRun: dailyRunBridge,
  ai: aiBridge,
  resumes: createResumesBridge(nativeIpcRenderer),
  needsYou: createNeedsYouBridge(nativeIpcRenderer),
  tracker: createTrackerBridge(nativeIpcRenderer),
  home: createHomeBridge(nativeIpcRenderer),
  activity: createActivityBridge(nativeIpcRenderer),
  profileWorkflow: createProfileWorkflowBridge(nativeIpcRenderer, (file) =>
    webUtils.getPathForFile(file),
  ),
  ping: () => ipcRenderer.invoke("system:ping") as Promise<DesktopPlatformPing>,
  firstScreenShown: () => ipcRenderer.send("system:first-screen-shown"),
  launchContext: () =>
    ipcRenderer.invoke(LAUNCH_CONTEXT_CHANNEL) as Promise<LaunchContext>,
  window: {
    close: () => ipcRenderer.invoke("window:close") as Promise<{ ok: true }>,
    showContextMenu: (input: DesktopContextMenuInput) =>
      ipcRenderer.invoke(
        "window:show-context-menu",
        input,
      ) as Promise<DesktopContextMenuResult>,
    getControlsState: () =>
      ipcRenderer.invoke(
        "window:get-controls-state",
      ) as Promise<DesktopWindowControlsState>,
    onControlsStateChange: (
      listener: (state: DesktopWindowControlsState) => void,
    ) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        state: DesktopWindowControlsState,
      ) => {
        listener(state);
      };

      ipcRenderer.on("window:controls-state-changed", handler);

      return () => {
        ipcRenderer.off("window:controls-state-changed", handler);
      };
    },
    setTheme: (theme: AppearanceTheme) =>
      ipcRenderer.invoke("window:set-theme", theme) as Promise<void>,
    minimize: () =>
      ipcRenderer.invoke(
        "window:minimize",
      ) as Promise<DesktopWindowControlsState>,
    toggleMaximize: () =>
      ipcRenderer.invoke(
        "window:toggle-maximize",
      ) as Promise<DesktopWindowControlsState>,
    setCloseGuardState: (input: DesktopWindowCloseGuardState) =>
      ipcRenderer.invoke("window:set-close-guard-state", input) as Promise<{
        ok: true;
      }>,
    resolveCloseRequest: (input: DesktopWindowCloseResolution) =>
      ipcRenderer.invoke("window:resolve-close-request", input) as Promise<{
        ok: true;
      }>,
    onCloseRequest: (
      listener: (request: DesktopWindowCloseRequest) => void,
    ) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        request: DesktopWindowCloseRequest,
      ) => {
        listener(request);
      };

      ipcRenderer.on("window:close-requested", handler);

      return () => {
        ipcRenderer.off("window:close-requested", handler);
      };
    },
  },
  liveAssistant: createLiveAssistantBridge({
    invoke: (channel, ...args) =>
      ipcRenderer.invoke(channel, ...args) as Promise<unknown>,
    on: (channel, listener) => {
      nativeIpcRenderer.on(channel, listener);
    },
    removeListener: (channel, listener) => {
      nativeIpcRenderer.removeListener(channel, listener);
    },
  }),
  jobFinder: {
    applyJobs: (input: ApplyJobsInput) =>
      ipcRenderer.invoke(
        "job-finder:apply-jobs",
        input,
      ) as Promise<ApplyJobsQueueResult>,
    listApplications: (input: ApplicationListQuery = {}) =>
      ipcRenderer.invoke(
        "job-finder:list-applications",
        input,
      ) as Promise<ApplicationListPage>,
    applicationsForJobs: (input: ApplicationsForJobsInput) =>
      ipcRenderer.invoke("job-finder:applications-for-jobs", input) as Promise<
        ApplicationRow[]
      >,
    getApplicationDetails: (input: ApplicationTarget) =>
      ipcRenderer.invoke(
        "job-finder:get-application-details",
        input,
      ) as Promise<ApplicationDetails | null>,
    previewApplicationResume: (input: ApplicationTarget) =>
      ipcRenderer.invoke(
        "job-finder:preview-application-resume",
        input,
      ) as Promise<Uint8Array | null>,
    openApplicationResume: (input: ApplicationTarget) =>
      ipcRenderer.invoke(
        "job-finder:open-application-resume",
        input,
      ) as Promise<ApplicationResumeActionResult>,
    revealApplicationResume: (input: ApplicationTarget) =>
      ipcRenderer.invoke(
        "job-finder:reveal-application-resume",
        input,
      ) as Promise<ApplicationResumeActionResult>,
    openApplication: (input: ApplicationTarget) =>
      ipcRenderer.invoke(
        "job-finder:open-application",
        input,
      ) as Promise<OpenApplicationResult>,
    sendApplication: (input: ApplicationTarget) =>
      ipcRenderer.invoke(
        "job-finder:send-application",
        input,
      ) as Promise<boolean>,
    refillApplication: (input: RefillApplicationInput) =>
      ipcRenderer.invoke(
        "job-finder:refill-application",
        input,
      ) as Promise<boolean>,
    saveApplicationLetter: (input: SaveApplicationLetterInput) =>
      ipcRenderer.invoke(
        "job-finder:save-application-letter",
        input,
      ) as Promise<SaveApplicationLetterResult>,
    getJobCoverLetter: (input: GetJobCoverLetterInput) =>
      ipcRenderer.invoke(
        "job-finder:get-job-cover-letter",
        input,
      ) as Promise<JobCoverLetterState>,
    saveJobCoverLetter: (input: SaveJobCoverLetterInput) =>
      ipcRenderer.invoke(
        "job-finder:save-job-cover-letter",
        input,
      ) as Promise<SaveJobCoverLetterResult>,
    draftJobCoverLetter: (input: DraftJobCoverLetterInput) =>
      ipcRenderer.invoke(
        "job-finder:draft-job-cover-letter",
        input,
      ) as Promise<DraftJobCoverLetterResult>,
    retryApplication: (input: ApplicationTarget) =>
      ipcRenderer.invoke(
        "job-finder:retry-application",
        input,
      ) as Promise<boolean>,
    reportApplicationSend: (input: ReportApplicationSendInput) =>
      ipcRenderer.invoke(
        "job-finder:report-application-send",
        input,
      ) as Promise<boolean>,
    ownSendReport: (input: ApplicationTarget) =>
      ipcRenderer.invoke(
        "job-finder:own-send-report",
        input,
      ) as Promise<OwnSendReport>,
    undoOwnSendReport: (input: ApplicationTarget) =>
      ipcRenderer.invoke(
        "job-finder:undo-own-send-report",
        input,
      ) as Promise<UndoOwnSendReportResult>,
    stopApplication: (input: ApplicationTarget) =>
      ipcRenderer.invoke(
        "job-finder:stop-application",
        input,
      ) as Promise<boolean>,
    resolveUncertainSend: (input: ResolveUncertainSendInput) =>
      ipcRenderer.invoke(
        "job-finder:resolve-uncertain-send",
        input,
      ) as Promise<boolean>,
    reopenConfirmedSend: (input: ReopenConfirmedSendInput) =>
      ipcRenderer.invoke(
        "job-finder:reopen-confirmed-send",
        input,
      ) as Promise<ReopenConfirmedSendResult>,
    checkUncertainSend: (input: ApplicationTarget) =>
      ipcRenderer.invoke(
        "job-finder:check-uncertain-send",
        input,
      ) as Promise<CheckUncertainSendResult>,
    listNeedsYou: (input: NeedsYouListQuery = {}) =>
      ipcRenderer.invoke(
        "job-finder:list-needs-you",
        input,
      ) as Promise<NeedsYouPage>,
    answerNeedsYou: (input: AnswerNeedsYouInput) =>
      ipcRenderer.invoke(
        "job-finder:answer-needs-you",
        input,
      ) as Promise<AnswerNeedsYouResult>,
    onApplicationsChange: (listener: (change: JobChange) => void) => {
      const handler = (_event: unknown, value: unknown) =>
        listener(value as JobChange);
      ipcRenderer.on("job-finder:applications-changed", handler);
      return () =>
        ipcRenderer.removeListener("job-finder:applications-changed", handler);
    },
    // A clicked "Search finished" notice opens the screen it is about.
    onOpenRoute: (listener: (route: string) => void) => {
      const handler = (_event: unknown, route: unknown) => {
        if (typeof route === "string" && route.startsWith("/job-finder/"))
          listener(route);
      };
      ipcRenderer.on("job-finder:open-route", handler);
      return () => {
        ipcRenderer.removeListener("job-finder:open-route", handler);
      };
    },
    listCandidateAssets: (
      input: CandidateAssetListInput = { includeDeleted: false },
    ) =>
      ipcRenderer.invoke(
        "job-finder:candidate-assets:list",
        input,
      ) as Promise<CandidateAssetListResult>,
    importCandidateAsset: (input: CandidateAssetImportInput) =>
      ipcRenderer.invoke(
        "job-finder:candidate-assets:import",
        input,
      ) as Promise<CandidateAssetImportResult>,
    deleteCandidateAsset: (input: CandidateAssetDeleteInput) =>
      ipcRenderer.invoke(
        "job-finder:candidate-assets:delete",
        input,
      ) as Promise<CandidateAssetDeleteResult>,
    openCandidateAsset: (input: CandidateAssetOpenInput) =>
      ipcRenderer.invoke(
        "job-finder:candidate-assets:open",
        input,
      ) as Promise<CandidateAssetOpenResult>,
    restoreCandidateAsset: (input: CandidateAssetRestoreInput) =>
      ipcRenderer.invoke(
        "job-finder:candidate-assets:restore",
        input,
      ) as Promise<CandidateAssetRestoreResult>,
    updateCandidateAssetKind: (input: CandidateAssetUpdateKindInput) =>
      ipcRenderer.invoke(
        "job-finder:candidate-assets:update-kind",
        input,
      ) as Promise<CandidateAssetUpdateKindResult>,
    exportDiagnostics: () =>
      ipcRenderer.invoke(
        "job-finder:export-diagnostics",
      ) as Promise<JobFinderDiagnosticExportResult>,
    resetWorkspace: () =>
      ipcRenderer.invoke("job-finder:reset-workspace") as Promise<void>,
    getStartupResetRecovery: () =>
      ipcRenderer.invoke(
        "job-finder:get-startup-reset-recovery",
      ) as Promise<JobFinderStartupResetRecoveryFact>,
    // Shows a file the app wrote in the OS file manager. It never opens or
    // runs the file, and the renderer keeps no filesystem access of its own.
    revealSavedFile: (path: string) =>
      ipcRenderer.invoke("job-finder:reveal-saved-file", {
        path,
      }) as Promise<RevealSavedFileResult>,
    writeClipboardText: (text: string) =>
      ipcRenderer.invoke("job-finder:write-clipboard-text", {
        text,
      }) as Promise<WriteClipboardTextResult>,
    ...(testApiEnabled
      ? {
          test: {
            loadApplicationsStoreDemo: (input: {
              sourceUrl: string;
              trackApplications?: boolean;
            }) =>
              ipcRenderer.invoke(
                "job-finder:test-load-applications-store-demo",
                input,
              ) as Promise<ApplicationStoreDemoResult>,
            getSystemThemeOverride: () => currentSystemThemeOverride,
            setSystemThemeOverride: (theme: "dark" | "light" | null) =>
              Promise.resolve().then(() => {
                applySystemThemeOverride(theme);
                return { ok: true as const };
              }),
            runResumeImportBenchmark: (
              input?: Partial<ResumeImportBenchmarkRequest>,
            ) =>
              ipcRenderer.invoke(
                "job-finder:test-run-resume-import-benchmark",
                input ?? {},
              ) as Promise<ResumeImportBenchmarkReport>,
            getResumeImportBenchmarkCases: () =>
              ipcRenderer.invoke(
                "job-finder:test-get-resume-import-benchmark-cases",
              ) as Promise<readonly ResumeImportBenchmarkCase[]>,
            importResumeFromPath: (
              sourcePath: string | { sourcePath: string; useVision?: boolean },
            ) =>
              ipcRenderer.invoke("job-finder:test-import-resume-from-path", {
                ...(typeof sourcePath === "string"
                  ? { sourcePath }
                  : sourcePath),
              }) as Promise<{
                profile: CandidateProfile;
                latestResumeImportRun: ResumeImportRun | null;
              }>,
          },
        }
      : {}),
  },
};

contextBridge.exposeInMainWorld("nestor", desktopApi);
