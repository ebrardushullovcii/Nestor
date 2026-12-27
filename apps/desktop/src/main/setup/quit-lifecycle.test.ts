import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createQuitLifecycleController,
  type QuitLifecycleControllerDeps,
  type QuitLifecycleMainWindow,
} from "./quit-lifecycle";

function createFakeMainWindow() {
  const didFinishLoad: Array<() => void> = [];
  const closed: Array<() => void> = [];
  const window: QuitLifecycleMainWindow = {
    webContents: {
      once(_event, listener) {
        didFinishLoad.push(listener);
      },
    },
    on(_event, listener) {
      closed.push(listener);
    },
  };
  return {
    window,
    emitDidFinishLoad: () => {
      for (const listener of didFinishLoad.splice(0)) listener();
    },
    emitClosed: () => {
      for (const listener of closed) listener();
    },
  };
}

function createHarness(overrides: Partial<QuitLifecycleControllerDeps> = {}) {
  let openAppWindows = 1;
  const deferredBackgroundInit = {
    rearm: vi.fn(),
    schedule: vi.fn(),
    cancelScheduled: vi.fn(),
    beginQuitTeardown: vi.fn(),
    releaseQuitLatch: vi.fn(),
    commitQuitTeardown: vi.fn(),
  };
  const closeGuard = {
    needsQuitConfirmation: vi.fn(() => false),
    confirmQuit: vi.fn(() => Promise.resolve(true)),
  };
  const deps: QuitLifecycleControllerDeps = {
    platform: "win32",
    firstScreenFallbackMs: 2_500,
    shutdownTimeoutMs: 5_000,
    postWillQuitExitMs: 2_000,
    deferredBackgroundInit,
    getMainWindowCloseGuard: () => closeGuard,
    countOpenAppWindows: () => openAppWindows,
    destroyRemainingWindows: vi.fn(),
    closeLiveAssistantPopup: vi.fn(),
    releaseLiveAssistantHotkeys: vi.fn(),
    stopRegisteredServices: vi.fn(),
    closeJobStore: vi.fn(),
    runAsyncShutdown: vi.fn(() => Promise.resolve()),
    requestQuit: vi.fn(),
    forceExit: vi.fn(),
    onShutdownTimeout: vi.fn(),
    onShutdownError: vi.fn(),
    ...overrides,
  };
  const controller = createQuitLifecycleController(deps);
  return {
    controller,
    deps,
    deferredBackgroundInit,
    closeGuard,
    setOpenAppWindows: (n: number) => {
      openAppWindows = n;
    },
  };
}

describe("createQuitLifecycleController", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("cancels fallback init timer, stops services, destroys lingering hidden windows, and quits when the last window closes on Windows", async () => {
    vi.useFakeTimers();
    let resolveAsyncShutdown!: () => void;
    const runAsyncShutdown = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAsyncShutdown = resolve;
        }),
    );
    const { controller, deps, deferredBackgroundInit, setOpenAppWindows } =
      createHarness({ platform: "win32", runAsyncShutdown });
    const win = createFakeMainWindow();

    controller.armMainWindow(win.window);
    win.emitDidFinishLoad();

    // Closing the main window before the 2.5s fallback cancels the timer and starts quit.
    setOpenAppWindows(0);
    win.emitClosed();
    vi.advanceTimersByTime(5_000);

    expect(deferredBackgroundInit.schedule).not.toHaveBeenCalled();
    expect(deferredBackgroundInit.cancelScheduled).toHaveBeenCalledTimes(1);
    expect(deferredBackgroundInit.beginQuitTeardown).toHaveBeenCalledTimes(1);
    expect(deps.stopRegisteredServices).toHaveBeenCalledTimes(1);
    expect(deps.closeLiveAssistantPopup).toHaveBeenCalled();
    expect(deps.destroyRemainingWindows).toHaveBeenCalledTimes(1);
    expect(deps.requestQuit).toHaveBeenCalledTimes(1);

    // before-quit prevents default once, runs async shutdown, then re-calls requestQuit.
    const event1 = { preventDefault: vi.fn() };
    controller.handleBeforeQuit(event1);
    expect(event1.preventDefault).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(deps.runAsyncShutdown).toHaveBeenCalledTimes(1);

    // Duplicate before-quit while async shutdown is still running is also prevented.
    const eventDuring = { preventDefault: vi.fn() };
    controller.handleBeforeQuit(eventDuring);
    expect(eventDuring.preventDefault).toHaveBeenCalledTimes(1);
    expect(deps.requestQuit).toHaveBeenCalledTimes(1);

    resolveAsyncShutdown();
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.requestQuit).toHaveBeenCalledTimes(2);

    // Second before-quit after async shutdown completes lets Electron proceed to will-quit.
    const event2 = { preventDefault: vi.fn() };
    controller.handleBeforeQuit(event2);
    expect(event2.preventDefault).not.toHaveBeenCalled();

    // will-quit finalizes store/tray once and arms the post-will-quit fallback exit timer.
    controller.handleWillQuit();
    expect(deps.closeJobStore).toHaveBeenCalledTimes(1);
    expect(deps.releaseLiveAssistantHotkeys).toHaveBeenCalledTimes(1);
    expect(deps.forceExit).not.toHaveBeenCalled();

    vi.advanceTimersByTime(2_000);
    expect(deps.forceExit).toHaveBeenCalledWith(0);
    controller.disposeTimersForTests();
  });

  it("keeps the app alive on macOS when the last window closes", () => {
    const { controller, deps, setOpenAppWindows } = createHarness({
      platform: "darwin",
    });
    const win = createFakeMainWindow();
    controller.armMainWindow(win.window);
    setOpenAppWindows(0);
    win.emitClosed();
    controller.handleWindowAllClosed();

    expect(deps.closeLiveAssistantPopup).toHaveBeenCalled();
    expect(deps.requestQuit).not.toHaveBeenCalled();
    expect(deps.destroyRemainingWindows).not.toHaveBeenCalled();
    controller.disposeTimersForTests();
  });

  it("quits on macOS when the last window closes after a shutdown a signal asked for", async () => {
    const { controller, deps } = createHarness({ platform: "darwin" });

    controller.handleBeforeQuit({ preventDefault: vi.fn() });
    await vi.waitFor(() => expect(deps.requestQuit).toHaveBeenCalledTimes(1));

    controller.handleWindowAllClosed();
    expect(deps.requestQuit).toHaveBeenCalledTimes(2);
  });

  it("finalizes synchronously and forces clean exit(0) if async shutdown exceeds timeout", async () => {
    vi.useFakeTimers();
    const { controller, deps } = createHarness({
      platform: "win32",
      shutdownTimeoutMs: 1_000,
      runAsyncShutdown: vi.fn(() => new Promise<void>(() => undefined)),
    });

    const event = { preventDefault: vi.fn() };
    controller.handleBeforeQuit(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1_000);

    expect(deps.onShutdownTimeout).toHaveBeenCalledTimes(1);
    expect(deps.closeJobStore).toHaveBeenCalledTimes(1);
    expect(deps.releaseLiveAssistantHotkeys).toHaveBeenCalledTimes(1);
    expect(deps.destroyRemainingWindows).toHaveBeenCalledTimes(1);
    expect(deps.forceExit).toHaveBeenCalledWith(0);
    controller.disposeTimersForTests();
  });

  it("releases the quit latch without tearing down services if close guard cancels quit", async () => {
    const { controller, deps, deferredBackgroundInit, closeGuard } =
      createHarness({ platform: "win32" });
    closeGuard.needsQuitConfirmation.mockReturnValue(true);
    closeGuard.confirmQuit.mockResolvedValue(false);

    const event = { preventDefault: vi.fn() };
    controller.handleBeforeQuit(event);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(deferredBackgroundInit.releaseQuitLatch).toHaveBeenCalledTimes(1),
    );
    expect(deps.runAsyncShutdown).not.toHaveBeenCalled();
    expect(deps.closeJobStore).not.toHaveBeenCalled();
    controller.disposeTimersForTests();
  });

  it("asks before quitting during a call, once per attempt", async () => {
    let answer = false;
    const confirmEnd = vi.fn(() => Promise.resolve(answer));
    const { controller, deps, deferredBackgroundInit } = createHarness({
      call: { running: () => true, confirmEnd, end: () => Promise.resolve() },
    });
    const event = () => ({ preventDefault: vi.fn() });

    controller.handleBeforeQuit(event());
    const repeated = event();
    controller.handleBeforeQuit(repeated);
    expect(repeated.preventDefault).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(deferredBackgroundInit.releaseQuitLatch).toHaveBeenCalledTimes(1),
    );
    expect(confirmEnd).toHaveBeenCalledTimes(1);
    expect(deps.requestQuit).not.toHaveBeenCalled();
    expect(controller.quitting()).toBe(false);

    answer = true;
    controller.handleBeforeQuit(event());
    await vi.waitFor(() => expect(deps.requestQuit).toHaveBeenCalledTimes(1));
    controller.handleBeforeQuit(event());
    await vi.waitFor(() => expect(deps.requestQuit).toHaveBeenCalledTimes(2));
    controller.handleBeforeQuit(event());
    await vi.waitFor(() => expect(controller.quitting()).toBe(true));
    expect(confirmEnd).toHaveBeenCalledTimes(2);
    controller.disposeTimersForTests();
  });

  it("saves the call before the shutdown, and not when an edit keeps Nestor open", async () => {
    let running = true;
    const end = vi.fn(() => {
      running = false;
      return Promise.reject(new Error("It could not be saved."));
    });
    const { controller, deps, deferredBackgroundInit, closeGuard } =
      createHarness({
        call: {
          running: () => running,
          confirmEnd: () => Promise.resolve(true),
          end,
        },
      });
    const quit = () => controller.handleBeforeQuit({ preventDefault: vi.fn() });
    closeGuard.needsQuitConfirmation.mockReturnValue(true);
    closeGuard.confirmQuit.mockResolvedValue(false);

    quit();
    await vi.waitFor(() => expect(deps.requestQuit).toHaveBeenCalledTimes(1));
    quit();
    await vi.waitFor(() =>
      expect(deferredBackgroundInit.releaseQuitLatch).toHaveBeenCalledTimes(1),
    );
    expect(end).not.toHaveBeenCalled();

    // Confirmed in the popup: neither question comes.
    closeGuard.confirmQuit.mockClear();
    controller.approveQuit();
    quit();
    expect(end).toHaveBeenCalledTimes(1);
    expect(deps.runAsyncShutdown).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(deps.requestQuit).toHaveBeenCalledTimes(2));
    quit();
    await vi.waitFor(() => expect(controller.quitting()).toBe(true));
    expect(closeGuard.confirmQuit).not.toHaveBeenCalled();
    expect(deps.runAsyncShutdown).toHaveBeenCalledTimes(1);
    controller.disposeTimersForTests();
  });
});
