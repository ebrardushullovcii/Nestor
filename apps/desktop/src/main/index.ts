import { registerNeedsYouRoutes } from "./routes/needs-you";
import { app, BaseWindow, BrowserWindow, ipcMain } from "electron";
import { appendFileSync, existsSync, statSync, truncateSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configureInterviewMediaPermissions } from "./setup/interview-media-permissions";
import { areAdvancedInterviewSurfacesEnabled } from "./setup/interview-surface-mode";
import { registerCoreDesktopRoutes } from "./setup/register-core-routes";
import {
  attachEmbeddedBrowserWhenLoaded,
  closeEmbeddedBrowserIfLoaded,
} from "./services/browser/load-embedded-browser";
import {
  hasSingleInstanceLock,
  startupDiagnosticsPath,
} from "./setup/desktop-startup";
import { resolveBrandIconPaths } from "./setup/brand-icons";
import { createMainWindow } from "./setup/window-shell";
import { registerFinishedWorkWindow } from "./setup/finished-work-notifier-instance";
import { createDeferredBackgroundInitController } from "./setup/deferred-background-init";
import { importJobFinderServices } from "./setup/import-job-finder-services";
import { createQuitLifecycleController } from "./setup/quit-lifecycle";
import { getMainWindowCloseGuard } from "./setup/main-window-close-guard";
import { closeJobStore, getJobStore } from "./services/job-store";
import {
  attachJobStoreWatchers,
  beginJobSearchShutdown,
  registerJobRoutes,
  suspendJobSearch,
} from "./services/job-commands";
import {
  scheduleDailyRunStartup,
  stopDailyRunScheduler,
} from "./services/daily-run";
import { registerDailyRunRoutes } from "./routes/daily-run";
import { registerAiSettingsRoutes } from "./routes/ai-settings";
import { registerResumeRoutes } from "./routes/resumes";
import { registerHomeRoutes } from "./routes/home";
import { registerProfileWorkflowRoutes } from "./routes/profile-workflow";
import { registerActivityRoutes } from "./routes/activity";
import { LAUNCH_CONTEXT_CHANNEL } from "@nestor/contracts";
import { readLaunchContext } from "@nestor/db/launch-context";
import { registerTrackerRoutes } from "./routes/tracker";
import { stopRegisteredServices } from "./services/service-stoppers";
import type * as InterviewOverlayApi from "./setup/interview-overlay-windows";
import type * as InterviewSessionControlsApi from "./setup/interview-session-controls";
import type * as CandidateAssetLibraryApi from "./services/job-finder/candidate-asset-library-instance";
import type * as LiveAssistantApi from "./services/live-assistant";
import { registerDesktopProcessTrace } from "./setup/desktop-process-trace";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
registerDesktopProcessTrace(
  app,
  path.join(currentDir, "..", ".verify-build.json"),
);

function recordStartupDiagnostic(message: string, error?: unknown) {
  if (!startupDiagnosticsPath || process.env.ELECTRON_ENABLE_LOGGING !== "1") {
    return;
  }

  try {
    // Developer diagnostics are never read by a screen or a product decision.
    if (
      existsSync(startupDiagnosticsPath) &&
      statSync(startupDiagnosticsPath).size > 1024 * 1024
    )
      truncateSync(startupDiagnosticsPath, 0);
    const detail =
      error instanceof Error
        ? `${error.name}: ${error.message}\n${error.stack ?? ""}`
        : "";
    appendFileSync(
      startupDiagnosticsPath,
      `${new Date().toISOString()} ${message} ${detail}\n`,
      "utf8",
    );
  } catch {
    // Startup diagnostics must never prevent the app from opening.
  }
}

const jobFinderShutdownTimeoutMs = 15_000;
const advancedInterviewSurfacesEnabled = areAdvancedInterviewSurfacesEnabled();

type CandidateAssetLibraryModule = typeof CandidateAssetLibraryApi;
type LiveAssistantModule = typeof LiveAssistantApi;
type InterviewOverlayModule = typeof InterviewOverlayApi;
type InterviewSessionControlsModule = typeof InterviewSessionControlsApi;

let jobFinderServicesPromise: ReturnType<
  typeof importJobFinderServices
> | null = null;
let candidateAssetLibraryModulePromise: Promise<CandidateAssetLibraryModule> | null =
  null;
let liveAssistantModulePromise: Promise<LiveAssistantModule> | null = null;
let interviewOverlayModulePromise: Promise<InterviewOverlayModule> | null =
  null;
let interviewSessionControlsModulePromise: Promise<InterviewSessionControlsModule> | null =
  null;

function loadJobFinderServices() {
  jobFinderServicesPromise ??= importJobFinderServices();
  return jobFinderServicesPromise;
}

function loadCandidateAssetLibraryModule() {
  candidateAssetLibraryModulePromise ??=
    import("./services/job-finder/candidate-asset-library-instance");
  return candidateAssetLibraryModulePromise;
}

function loadLiveAssistantModule() {
  liveAssistantModulePromise ??= import("./services/live-assistant");
  return liveAssistantModulePromise;
}

function loadInterviewOverlayModule() {
  interviewOverlayModulePromise ??= import("./setup/interview-overlay-windows");
  return interviewOverlayModulePromise;
}

function loadInterviewSessionControlsModule() {
  interviewSessionControlsModulePromise ??=
    import("./setup/interview-session-controls");
  return interviewSessionControlsModulePromise;
}

let closeInterviewOverlayWindows = () => {};
let disposeInterviewSessionControls = () => {};

// The 500ms deferred service initialization owns the background eager loads.
// It is gated on quit: `beginQuitTeardown()` latches before any confirmation
// or shutdown work runs so a late timer can never recreate a service during
// teardown, and in-flight chains re-check the gate between steps. An
// explicitly cancelled quit releases the latch (re-arming the still-needed
// run exactly once, since services were never torn down); once actual
// shutdown commits, the latch is permanent. Feature routes also lazily load
// their own services on demand.
/** How long after the page loads background services start at the latest. */
const FIRST_SCREEN_FALLBACK_MS = 2_500;
const mainWindows = new Set<BrowserWindow>();

function destroyRemainingWindows(): void {
  for (const win of BaseWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.destroy();
    }
  }
}

const deferredBackgroundInit = createDeferredBackgroundInitController({
  // Counted from the window's page load, not its creation; see below.
  scheduleDelayMs: 150,
  advancedInterviewSurfacesEnabled,
  loadJobFinderServices,
  loadCandidateAssetLibraryModule,
  loadLiveAssistantModule,
  loadInterviewOverlayModule,
  loadInterviewSessionControlsModule,
  initializeInterviewSurfaces: (overlay, sessionControls) => {
    closeInterviewOverlayWindows = overlay.closeInterviewOverlayWindows;
    disposeInterviewSessionControls =
      sessionControls.disposeInterviewSessionControls;
    overlay.initializeInterviewOverlayWindows(currentDir);
    sessionControls.initializeInterviewSessionControls();
  },
  onDiagnostic: recordStartupDiagnostic,
  onError: (message, error) => console.error(message, error),
});

async function shutdownJobFinderServicesIfLoaded(): Promise<void> {
  if (!jobFinderServicesPromise) {
    return;
  }

  const { shutdownJobFinderRuntime } = await jobFinderServicesPromise;
  // The assistant's running turns are marked interrupted before the
  // work they started stops.
  const { shutdownAssistantHost } =
    await import("./services/assistant/assistant-service");
  await shutdownAssistantHost();
  await shutdownJobFinderRuntime();
}

async function shutdownLiveAssistantIfLoaded(): Promise<void> {
  if (!liveAssistantModulePromise) {
    return;
  }

  const { shutdownLiveAssistantService } = await liveAssistantModulePromise;
  await shutdownLiveAssistantService();
}

const quitLifecycle = createQuitLifecycleController({
  platform: process.platform,
  firstScreenFallbackMs: FIRST_SCREEN_FALLBACK_MS,
  shutdownTimeoutMs: jobFinderShutdownTimeoutMs,
  deferredBackgroundInit,
  getMainWindowCloseGuard,
  countOpenAppWindows: () => {
    let open = 0;
    for (const win of mainWindows) {
      if (!win.isDestroyed()) open += 1;
    }
    return open;
  },
  destroyRemainingWindows,
  closeInterviewOverlayWindows: () => closeInterviewOverlayWindows(),
  disposeInterviewSessionControls: () => disposeInterviewSessionControls(),
  stopRegisteredServices,
  closeJobStore,
  runAsyncShutdown: async () => {
    stopDailyRunScheduler();
    beginJobSearchShutdown();
    // The assistant may itself be waiting for Job Finder to start.
    // Cancel that wait before awaiting either service's shutdown.
    if (jobFinderServicesPromise) {
      const { beginJobFinderShutdown } = await jobFinderServicesPromise;
      beginJobFinderShutdown();
    }
    // Wait for every independent cleanup branch to settle before `will-quit`
    // closes SQLite, so one branch's rejection cannot tear down the database
    // while another service is still flushing its final writes.
    const results = await Promise.allSettled([
      shutdownJobFinderServicesIfLoaded(),
      shutdownLiveAssistantIfLoaded(),
      suspendJobSearch(),
      closeEmbeddedBrowserIfLoaded(),
    ]);
    const firstRejection = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (firstRejection) throw firstRejection.reason;
  },
  requestQuit: () => app.quit(),
  forceExit: (code) => app.exit(code),
  onShutdownTimeout: () => {
    console.warn(
      `[Desktop] Desktop service shutdown exceeded ${jobFinderShutdownTimeoutMs}ms; exiting cleanly.`,
    );
  },
  onShutdownError: (error) => {
    console.warn(
      "[Desktop] Failed to shut down Job Finder before quit.",
      error,
    );
  },
});

/**
 * Starts background services for a main window: once its first screen is
 * usable, or shortly after its page loads if it never says so (a window that
 * opens on another screen). Closing it before then cancels the start; a
 * window opened later (macOS, from the dock) arms it again.
 */
function armBackgroundServices(window: BrowserWindow): void {
  mainWindows.add(window);
  window.on("closed", () => {
    mainWindows.delete(window);
  });
  quitLifecycle.armMainWindow(window);
}

function loadJobFinderRoutes(): Promise<void> {
  return import("./setup/register-job-finder-routes").then(
    ({ registerJobFinderDesktopRoutes }) => {
      registerJobFinderDesktopRoutes(ipcMain);
      recordStartupDiagnostic("Job Finder routes registered");
    },
  );
}

function loadJobFinderAssetRoutes(): Promise<void> {
  return import("./setup/register-job-finder-asset-routes").then(
    ({ registerJobFinderAssetDesktopRoutes }) => {
      registerJobFinderAssetDesktopRoutes(ipcMain);
      recordStartupDiagnostic("Job Finder asset routes registered");
    },
  );
}

function loadLiveAssistantRoutes(): Promise<void> {
  return import("./setup/register-live-assistant-routes").then(
    ({ registerLiveAssistantDesktopRoutes }) => {
      registerLiveAssistantDesktopRoutes(ipcMain);
      recordStartupDiagnostic("Live Assistant routes registered");
    },
  );
}

function createMainWindowSafely(): BrowserWindow | null {
  try {
    const window = createMainWindow(currentDir);
    attachEmbeddedBrowserWhenLoaded(window);
    registerFinishedWorkWindow(window);
    return window;
  } catch (error) {
    recordStartupDiagnostic("main window creation failed", error);
    console.error("[Desktop] Failed to create the main window.", error);
    app.quit();
    return null;
  }
}

// Keep the large feature-route graph off Electron's critical path to the first
// window. The core IPC surface is registered synchronously; the preload bridge
// waits on the readiness channel before invoking any deferred feature route.
// Loading begins on the first feature call, after the renderer has had an
// opportunity to paint its honest loading state, without exposing an IPC race.
let jobFinderRoutesPromise: Promise<void> | null = null;
let jobFinderAssetRoutesPromise: Promise<void> | null = null;
let liveAssistantRoutesPromise: Promise<void> | null = null;

function ensureJobFinderRoutesReady(): Promise<void> {
  jobFinderRoutesPromise ??= hasSingleInstanceLock
    ? loadJobFinderRoutes()
    : Promise.resolve();
  return jobFinderRoutesPromise;
}

function ensureJobFinderAssetRoutesReady(): Promise<void> {
  jobFinderAssetRoutesPromise ??= hasSingleInstanceLock
    ? loadJobFinderAssetRoutes()
    : Promise.resolve();
  return jobFinderAssetRoutesPromise;
}

function ensureLiveAssistantRoutesReady(): Promise<void> {
  liveAssistantRoutesPromise ??= hasSingleInstanceLock
    ? loadLiveAssistantRoutes()
    : Promise.resolve();
  return liveAssistantRoutesPromise;
}

if (hasSingleInstanceLock) {
  registerCoreDesktopRoutes(
    ipcMain,
    ensureJobFinderRoutesReady,
    ensureJobFinderAssetRoutesReady,
    ensureLiveAssistantRoutesReady,
  );
  registerJobRoutes(ipcMain, { deferStoreOpen: true });
  registerResumeRoutes(ipcMain);
  registerNeedsYouRoutes(ipcMain);
  registerTrackerRoutes(ipcMain);
  registerHomeRoutes(ipcMain);
  registerProfileWorkflowRoutes(ipcMain);
  registerActivityRoutes(ipcMain);
  registerDailyRunRoutes(ipcMain);
  registerAiSettingsRoutes(ipcMain);
  ipcMain.handle(LAUNCH_CONTEXT_CHANNEL, () =>
    readLaunchContext(getJobStore()),
  );
}

recordStartupDiagnostic("main module loaded");
if (!hasSingleInstanceLock) {
  recordStartupDiagnostic("secondary app instance exiting");
  app.quit();
}

app.on("second-instance", () => {
  const existingWindow = BrowserWindow.getAllWindows()[0];
  if (!existingWindow) {
    return;
  }

  if (existingWindow.isMinimized()) {
    existingWindow.restore();
  }
  existingWindow.show();
  existingWindow.focus();
});

void app
  .whenReady()
  .then(() => {
    if (!hasSingleInstanceLock) {
      return;
    }
    recordStartupDiagnostic("app ready");
    if (process.platform === "darwin" && !app.isPackaged) {
      const brandIcons = resolveBrandIconPaths(app.getAppPath());
      if (brandIcons) app.dock?.setIcon(brandIcons.appIcon);
    }
    recordStartupDiagnostic("creating main window");
    const mainWindow = createMainWindowSafely();
    if (!mainWindow) {
      return;
    }
    recordStartupDiagnostic("main window created");
    // Open SQLite and attach change watchers right after `loadFile` has started
    // so main-process DB open overlaps with Chromium booting the renderer.
    try {
      attachJobStoreWatchers();
    } catch (error) {
      console.error("[Desktop] The Job Finder store failed to open.", error);
    }
    // Background services share main's thread with the first screen, so
    // they start once it is usable (whichever window says so first).
    ipcMain.on("system:first-screen-shown", () =>
      deferredBackgroundInit.schedule(),
    );
    armBackgroundServices(mainWindow);
    // Start the lightweight SQLite Daily run scheduler after the main window
    // exists (only reads 1 row and arms a timer unless a catch-up run is due).
    scheduleDailyRunStartup(250);

    configureInterviewMediaPermissions();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        const window = createMainWindowSafely();
        if (window) armBackgroundServices(window);
      }
    });
  })
  .catch((error) => {
    recordStartupDiagnostic("startup failed", error);
    console.error(
      "[Desktop] Startup failed before the main window was ready.",
      error,
    );
    app.quit();
  });

app.on("before-quit", (event) => {
  quitLifecycle.handleBeforeQuit(event);
});

app.on("window-all-closed", () => {
  quitLifecycle.handleWindowAllClosed();
});

app.on("will-quit", () => {
  quitLifecycle.handleWillQuit();
});
