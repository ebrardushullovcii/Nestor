import { closeCompanionRelayIfLoaded } from "../services/browser/companion/load-companion-relay";
import { runShutdownWithTimeout } from "./shutdown-with-timeout";

export interface QuitLifecycleMainWindow {
  webContents: {
    once(event: "did-finish-load", listener: () => void): void;
  };
  on(event: "closed", listener: () => void): void;
}

export interface QuitLifecycleDeferredInit {
  rearm(): void;
  schedule(): void;
  cancelScheduled(): void;
  beginQuitTeardown(): void;
  releaseQuitLatch(): void;
  commitQuitTeardown(): void;
}

export interface QuitLifecycleCloseGuard {
  needsQuitConfirmation(): boolean;
  confirmQuit(): Promise<boolean>;
}

export interface QuitLifecycleControllerDeps {
  platform: NodeJS.Platform;
  firstScreenFallbackMs: number;
  shutdownTimeoutMs: number;
  postWillQuitExitMs?: number;
  deferredBackgroundInit: QuitLifecycleDeferredInit;
  getMainWindowCloseGuard: () => QuitLifecycleCloseGuard;
  countOpenAppWindows: () => number;
  destroyRemainingWindows: () => void;
  closeInterviewOverlayWindows: () => void;
  disposeInterviewSessionControls: () => void;
  stopRegisteredServices: () => void;
  closeJobStore: () => void;
  runAsyncShutdown: () => Promise<void>;
  requestQuit: () => void;
  forceExit: (code: number) => void;
  onShutdownTimeout?: () => void;
  onShutdownError?: (error: unknown) => void;
}

/**
 * Coordinates main-window close, `window-all-closed`, `before-quit`, and
 * `will-quit` so closing the last window on Windows/Linux synchronously halts
 * background queues/timers, closes lingering auxiliary/hidden windows, awaits
 * bounded async teardown, and never leaves `electron.exe` resident.
 */
export function createQuitLifecycleController(
  deps: QuitLifecycleControllerDeps,
) {
  let shutdownInFlight = false;
  let shutdownCompleted = false;
  let quitApprovedByCloseGuard = false;
  let finalized = false;
  let postWillQuitTimer: ReturnType<typeof setTimeout> | null = null;
  const fallbackTimers = new Set<ReturnType<typeof setTimeout>>();

  const clearFallbackTimers = () => {
    for (const timer of fallbackTimers) clearTimeout(timer);
    fallbackTimers.clear();
  };

  const finalizeSyncOnce = () => {
    if (finalized) return;
    finalized = true;
    clearFallbackTimers();
    deps.stopRegisteredServices();
    deps.closeInterviewOverlayWindows();
    deps.destroyRemainingWindows();
    deps.closeJobStore();
    deps.disposeInterviewSessionControls();
  };

  const beginNonMacLastWindowQuit = () => {
    deps.deferredBackgroundInit.beginQuitTeardown();
    deps.stopRegisteredServices();
    deps.closeInterviewOverlayWindows();
    deps.destroyRemainingWindows();
    deps.requestQuit();
  };

  return {
    armMainWindow(window: QuitLifecycleMainWindow): void {
      deps.deferredBackgroundInit.rearm();
      let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
      window.webContents.once("did-finish-load", () => {
        fallbackTimer = setTimeout(() => {
          if (fallbackTimer) fallbackTimers.delete(fallbackTimer);
          fallbackTimer = null;
          deps.deferredBackgroundInit.schedule();
        }, deps.firstScreenFallbackMs);
        fallbackTimer.unref?.();
        fallbackTimers.add(fallbackTimer);
      });
      window.on("closed", () => {
        if (fallbackTimer) {
          clearTimeout(fallbackTimer);
          fallbackTimers.delete(fallbackTimer);
          fallbackTimer = null;
        }
        deps.deferredBackgroundInit.cancelScheduled();
        deps.closeInterviewOverlayWindows();
        if (deps.platform !== "darwin" && deps.countOpenAppWindows() === 0) {
          beginNonMacLastWindowQuit();
        }
      });
    },

    handleWindowAllClosed(): void {
      clearFallbackTimers();
      deps.closeInterviewOverlayWindows();
      if (deps.platform !== "darwin") {
        beginNonMacLastWindowQuit();
      }
    },

    handleBeforeQuit(event: { preventDefault(): void }): void {
      if (shutdownCompleted) {
        return;
      }
      if (shutdownInFlight) {
        event.preventDefault();
        return;
      }

      deps.deferredBackgroundInit.beginQuitTeardown();

      const closeGuard = deps.getMainWindowCloseGuard();
      if (!quitApprovedByCloseGuard && closeGuard.needsQuitConfirmation()) {
        event.preventDefault();
        void closeGuard.confirmQuit().then((proceed) => {
          if (!proceed) {
            deps.deferredBackgroundInit.releaseQuitLatch();
            return;
          }
          quitApprovedByCloseGuard = true;
          deps.requestQuit();
        });
        return;
      }

      clearFallbackTimers();
      deps.deferredBackgroundInit.commitQuitTeardown();
      deps.stopRegisteredServices();
      shutdownInFlight = true;
      event.preventDefault();
      void runShutdownWithTimeout(
        async () => {
          try {
            await deps.runAsyncShutdown();
          } finally {
            await closeCompanionRelayIfLoaded();
          }
        },
        deps.shutdownTimeoutMs,
        () => {
          deps.onShutdownTimeout?.();
        },
      ).then((result) => {
        shutdownCompleted = true;
        if (result.status === "failed") {
          deps.onShutdownError?.(result.error);
        }
        if (result.status === "timed-out") {
          finalizeSyncOnce();
          deps.forceExit(0);
          return;
        }
        deps.requestQuit();
      });
    },

    handleWillQuit(): void {
      finalizeSyncOnce();
      const postExitMs = deps.postWillQuitExitMs ?? 2_000;
      if (deps.platform !== "darwin" && postExitMs > 0 && !postWillQuitTimer) {
        postWillQuitTimer = setTimeout(() => {
          postWillQuitTimer = null;
          deps.forceExit(0);
        }, postExitMs);
        postWillQuitTimer.unref?.();
      }
    },

    disposeTimersForTests(): void {
      clearFallbackTimers();
      if (postWillQuitTimer) {
        clearTimeout(postWillQuitTimer);
        postWillQuitTimer = null;
      }
    },
  };
}
