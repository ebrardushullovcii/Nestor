import { registerNeedsYouRoutes } from "./routes/needs-you";
import {
  app,
  BaseWindow,
  type BrowserWindow,
  dialog,
  ipcMain,
  powerMonitor,
} from "electron";
import { appendFileSync, existsSync, statSync, truncateSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  configureMediaPermissions,
  enableSystemAudioLoopback,
} from "./live-assistant/transcription/media-permissions";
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
import { createAppTray } from "./setup/app-tray";
import {
  giveKeyboardBack,
  hideWindow,
  showWindow,
} from "./setup/background-window";
import { createMainWindow } from "./setup/window-shell";
import {
  registerFinishedWorkWindow,
  showAppNotification,
} from "./setup/finished-work-notifier-instance";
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
import { applyMacIcons } from "./setup/mac-icons";
import { readMacIcons } from "@nestor/db/job-store";
import { readLaunchContext } from "@nestor/db/launch-context";
import { registerTrackerRoutes } from "./routes/tracker";
import { stopRegisteredServices } from "./services/service-stoppers";
import type * as CandidateAssetLibraryApi from "./services/job-finder/documents/candidate-asset-library-instance";
import { registerDesktopProcessTrace } from "./setup/desktop-process-trace";
import { carryOnAfterErrors } from "./setup/carry-on-after-errors";
import type * as LiveAssistantHost from "./live-assistant/live-assistant-host";
import { followWorkspace } from "./live-assistant/windows/window-protection";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
if (hasSingleInstanceLock) {
  registerDesktopProcessTrace(
    app,
    path.join(currentDir, "..", ".verify-build.json"),
  );
}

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
const CARRIED_ON =
  "Nestor had a problem and carried on. If something looks wrong, restart Nestor after the call.";
enableSystemAudioLoopback();

type CandidateAssetLibraryModule = typeof CandidateAssetLibraryApi;

let jobFinderServicesPromise: ReturnType<
  typeof importJobFinderServices
> | null = null;
let candidateAssetLibraryModulePromise: Promise<CandidateAssetLibraryModule> | null =
  null;

function loadJobFinderServices() {
  jobFinderServicesPromise ??= importJobFinderServices();
  return jobFinderServicesPromise;
}

function loadCandidateAssetLibraryModule() {
  candidateAssetLibraryModulePromise ??=
    import("./services/job-finder/documents/candidate-asset-library-instance");
  return candidateAssetLibraryModulePromise;
}

/** Set once Live Assistant's routes load; the host itself opens on first use. */
let liveAssistantHost: typeof LiveAssistantHost | null = null;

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

const mainWindow = () => mainWindows.values().next().value;
const currentCall = () => liveAssistantHost?.liveAssistantCall() ?? null;
let tray: ReturnType<typeof createAppTray> = null;

const unsavedEdits = () => getMainWindowCloseGuard().needsQuitConfirmation();
/** Without a question: any would come up over the meeting. */
function quitAtOnce() {
  quitLifecycle.approveQuit();
  app.quit();
}
const inStealth = () => !!currentCall()?.stealth;

/** Puts the icon in the menu bar or tray. On a Mac the person can turn it off. */
function placeTray(shown = true) {
  if (shown)
    tray ??= createAppTray({
      open: () => showWindow(mainWindow()),
      call: currentCall,
      loses: () => inStealth() && unsavedEdits(),
      quit: () => (inStealth() ? quitAtOnce() : app.quit()),
    });
  else {
    tray?.remove();
    tray = null;
  }
}

/** Before the saved choice can be read, the icon is there. */
function followMacIcons() {
  const follow = () => {
    const saved = readMacIcons(getJobStore());
    placeTray(saved.showInMenuBar);
    const icons = applyMacIcons(saved, !!tray);
    if (icons) liveAssistantHost?.macIconsChanged(icons);
  };
  try {
    follow();
    getJobStore().onChange(({ cause }) => {
      if (cause === "settings") follow();
    });
  } catch (error) {
    placeTray();
    console.error("[Desktop] The Mac icon settings can't be read.", error);
  }
}

/** Set when the computer shuts down or logs out: no questions then. */
let systemStopping = false;

async function confirmCallEnd(): Promise<boolean> {
  app.focus({ steal: true });
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: "End the call and quit Nestor?",
    detail: "A call is running. Its transcript and answers so far are saved.",
    buttons: ["End call and quit", "Keep the call"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  });
  return response === 0;
}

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
  loadJobFinderServices,
  loadCandidateAssetLibraryModule,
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
  await liveAssistantHost?.shutdownLiveAssistantHost();
}

const quitLifecycle = createQuitLifecycleController({
  platform: process.platform,
  firstScreenFallbackMs: FIRST_SCREEN_FALLBACK_MS,
  shutdownTimeoutMs: jobFinderShutdownTimeoutMs,
  deferredBackgroundInit,
  getMainWindowCloseGuard: () => {
    const guard = getMainWindowCloseGuard();
    return {
      needsQuitConfirmation: () => guard.needsQuitConfirmation(),
      confirmQuit: () => {
        // Its question is asked inside the window, which may be hidden.
        showWindow(mainWindow());
        return guard.confirmQuit();
      },
    };
  },
  call: {
    running: () => !systemStopping && !!currentCall(),
    confirmEnd: confirmCallEnd,
    end: async () => liveAssistantHost?.endLiveAssistantCallToQuit(),
  },
  countOpenAppWindows: () => {
    let open = 0;
    for (const win of mainWindows) {
      if (!win.isDestroyed()) open += 1;
    }
    return open;
  },
  destroyRemainingWindows,
  closeLiveAssistantPopup: () => liveAssistantHost?.closeLiveAssistantPopup(),
  releaseLiveAssistantHotkeys: () =>
    liveAssistantHost?.releaseLiveAssistantHotkeys(),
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
  return Promise.all([
    import("./live-assistant/ipc-routes"),
    import("./live-assistant/live-assistant-host"),
  ]).then(([{ registerLiveAssistantRoutes }, hostModule]) => {
    liveAssistantHost = hostModule;
    hostModule.onLiveAssistantCall(() => tray?.update());
    hostModule.onLiveAssistantQuit({ unsaved: unsavedEdits, quit: quitAtOnce });
    registerLiveAssistantRoutes(ipcMain, currentDir);
    recordStartupDiagnostic("Live Assistant routes registered");
  });
}

function createMainWindowSafely(): BrowserWindow | null {
  try {
    const window = createMainWindow(currentDir, (closing, event) => {
      // Without an icon to bring it back, closing still quits. A Mac doesn't
      // need one: opening Nestor again shows the window.
      const comesBack = !!tray || process.platform === "darwin";
      if (quitLifecycle.quitting()) {
        getMainWindowCloseGuard().approveNextClose();
        return false;
      }
      if (!comesBack) return false;
      event.preventDefault();
      const call = currentCall();
      hideWindow(closing, {
        inCall: !!call,
        stealth: !!call?.stealth,
        icon: !!tray,
      });
      return true;
    });
    attachEmbeddedBrowserWhenLoaded(window);
    followWorkspace(window, () => !!currentCall());
    giveKeyboardBack(window);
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

// Nestor started a second time as a program. A Mac's Spotlight, Raycast and
// Finder ask the running one instead ("activate" below).
app.on("second-instance", () => {
  showWindow(mainWindow());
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
    if (process.platform !== "darwin") placeTray();
    powerMonitor.on("shutdown", () => {
      systemStopping = true;
    });
    const firstWindow = createMainWindowSafely();
    if (!firstWindow) {
      return;
    }
    recordStartupDiagnostic("main window created");
    carryOnAfterErrors(() => {
      // In a call only its own windows say it: they stay out of a shared screen.
      if (liveAssistantHost?.tellLiveAssistantCall(CARRIED_ON)) return;
      showAppNotification(
        { title: "Something went wrong in Nestor", body: CARRIED_ON },
        () => showWindow(mainWindow()),
      );
    });
    // Open SQLite and attach change watchers right after `loadFile` has started
    // so main-process DB open overlaps with Chromium booting the renderer.
    try {
      attachJobStoreWatchers();
    } catch (error) {
      console.error("[Desktop] The Job Finder store failed to open.", error);
    }
    if (process.platform === "darwin") followMacIcons();
    // Background services share main's thread with the first screen, so
    // they start once it is usable (whichever window says so first).
    ipcMain.on("system:first-screen-shown", () =>
      deferredBackgroundInit.schedule(),
    );
    armBackgroundServices(firstWindow);
    // Start the lightweight SQLite Daily run scheduler after the main window
    // exists (only reads 1 row and arms a timer unless a catch-up run is due).
    scheduleDailyRunStartup(250);
    // Model sizes, addresses and retirements come from models.dev; checks start
    // after the window so the first paint never waits on them.
    setTimeout(() => {
      void import("./services/model-catalog").then((catalog) =>
        catalog.startModelCatalogChecks(),
      );
    }, 3_000).unref();
    // Interview reminders run whichever module is open; Live Assistant itself
    // loads only when a reminder is due.
    setTimeout(() => {
      void import("./live-assistant/jobs/round-reminders").then((reminders) =>
        reminders.startLiveAssistantReminders(
          currentDir,
          ensureLiveAssistantRoutesReady,
        ),
      );
    }, 5_000).unref();

    configureMediaPermissions(() => liveAssistantHost?.liveAssistantAccess());

    // The Dock icon, or Nestor opened again while it runs, in the Dock or not.
    app.on("activate", () => {
      const existing = mainWindow();
      // Also when it is in view: it can be behind another app's windows.
      if (existing) return showWindow(existing);
      const window = createMainWindowSafely();
      if (window) armBackgroundServices(window);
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
