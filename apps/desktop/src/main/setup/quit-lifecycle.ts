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

/** Quitting ends a running call, so it asks first. */
export interface QuitLifecycleCall {
  running(): boolean;
  confirmEnd(): Promise<boolean>;
  /** Ends it as End does, so its last words are saved. */
  end(): Promise<void>;
}

export interface QuitLifecycleControllerDeps {
  platform: NodeJS.Platform;
  firstScreenFallbackMs: number;
  shutdownTimeoutMs: number;
  postWillQuitExitMs?: number;
  deferredBackgroundInit: QuitLifecycleDeferredInit;
  getMainWindowCloseGuard: () => QuitLifecycleCloseGuard;
  call?: QuitLifecycleCall;
  countOpenAppWindows: () => number;
  destroyRemainingWindows: () => void;
  closeLiveAssistantPopup: () => void;
  releaseLiveAssistantHotkeys: () => void;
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
  let callEndApproved = false;
  let callEnded = false;
  /** A question is open, or the call is being saved. */
  let waiting = false;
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
    deps.closeLiveAssistantPopup();
    deps.destroyRemainingWindows();
    deps.closeJobStore();
    deps.releaseLiveAssistantHotkeys();
  };

  /** The next thing to ask before quitting, or null when nothing is left. */
  const nextQuestion = () => {
    const { call } = deps;
    if (call && !callEndApproved && call.running())
      return () =>
        call.confirmEnd().then((ok) => {
          callEndApproved = ok;
          return ok;
        });
    const closeGuard = deps.getMainWindowCloseGuard();
    if (!quitApprovedByCloseGuard && closeGuard.needsQuitConfirmation())
      return () =>
        closeGuard.confirmQuit().then((ok) => {
          quitApprovedByCloseGuard = ok;
          return ok;
        });
    return null;
  };

  const beginNonMacLastWindowQuit = () => {
    deps.deferredBackgroundInit.beginQuitTeardown();
    deps.stopRegisteredServices();
    deps.closeLiveAssistantPopup();
    deps.destroyRemainingWindows();
    deps.requestQuit();
  };

  return {
    /** The person confirmed it already, and knows what is lost: the next quit asks nothing. */
    approveQuit(): void {
      callEndApproved = true;
      quitApprovedByCloseGuard = true;
    },

    /** Windows close for real only once shutdown is done. */
    quitting: () => shutdownCompleted,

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
        deps.closeLiveAssistantPopup();
        if (deps.platform !== "darwin" && deps.countOpenAppWindows() === 0) {
          beginNonMacLastWindowQuit();
        }
      });
    },

    handleWindowAllClosed(): void {
      clearFallbackTimers();
      deps.closeLiveAssistantPopup();
      if (deps.platform !== "darwin") {
        beginNonMacLastWindowQuit();
      } else if (shutdownCompleted) {
        // After a signal (Ctrl+C in the terminal) Electron forgets that it was
        // quitting once the first quit was held back, and stays without a window.
        deps.requestQuit();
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

      if (waiting) {
        event.preventDefault();
        return;
      }
      const ask = nextQuestion();
      if (ask) {
        event.preventDefault();
        waiting = true;
        void ask()
          .catch(() => true)
          .then((proceed) => {
            waiting = false;
            if (!proceed) {
              callEndApproved = false;
              callEnded = false;
              quitApprovedByCloseGuard = false;
              deps.deferredBackgroundInit.releaseQuitLatch();
              return;
            }
            deps.requestQuit();
          });
        return;
      }

      // After the last question, so "Keep the call" and "Stay" really keep it.
      if (deps.call && !callEnded && deps.call.running()) {
        event.preventDefault();
        waiting = true;
        void deps.call
          .end()
          // Quitting goes on; what was saved until then stays.
          .catch(() => undefined)
          .then(() => {
            callEnded = true;
            waiting = false;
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
