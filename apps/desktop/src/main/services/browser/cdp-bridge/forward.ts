import {
  type Params,
  type AttachedPage,
  type SessionBinding,
  record,
  string,
} from "./protocol";
import type { BridgeState } from "./bridge-state";
import {
  WAIT_FOR_PAINT,
  acquireInputPaintHold,
  scheduleInputPaintRelease,
  waitForPaintFrame,
} from "./input-paint";

const WAKE_PAGE_METHODS = new Set([
  "Runtime.evaluate",
  "Runtime.callFunctionOn",
  "Runtime.awaitPromise",
  "Runtime.runScript",
  "Page.navigate",
  "Page.reload",
  "Page.getLayoutMetrics",
  "Page.captureScreenshot",
  "Page.printToPDF",
  "Page.createIsolatedWorld",
]);

/**
 * Resolves with the tab that the next page command carrying `token` is sent
 * to, or null after `timeoutMs`. A run evaluates the token in its own page;
 * the command passes through here on the way to exactly one tab, so this is
 * how the host learns which tab a run is working in without comparing URLs.
 */
export function waitForToken(
  bridge: BridgeState,
  token: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | null> {
  return new Promise((resolve) => {
    const finish = (tabId: string | null) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      bridge.tokenWaiters.delete(token);
      resolve(tabId);
    };
    const onAbort = () => finish(null);
    const timer = setTimeout(onAbort, timeoutMs);
    bridge.tokenWaiters.set(token, finish);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

export async function forwardToPage(
  bridge: BridgeState,
  binding: SessionBinding,
  method: string,
  params: Params,
): Promise<Params> {
  if (bridge.tokenWaiters.size > 0) {
    const text = JSON.stringify(params);
    for (const [token, resolve] of [...bridge.tokenWaiters]) {
      if (text.includes(token)) resolve(binding.target.page.id);
    }
  }
  const { target } = binding;
  const { contents, id: pageId } = target.page;
  const input = method.startsWith("Input.");
  const mouse = method === "Input.dispatchMouseEvent";
  // Wake for page work. Network continuation and protocol configuration
  // must pass through while navigation is paused; a focus command may
  // itself wait for that navigation and deadlock interception setup.
  const wakePage =
    input ||
    method.startsWith("DOM.") ||
    method.startsWith("DOMSnapshot.") ||
    method.startsWith("Accessibility.") ||
    WAKE_PAGE_METHODS.has(method);
  const needsFocus =
    input ||
    method === "Page.captureScreenshot" ||
    method === "Page.printToPDF";
  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  let focusReady: Promise<void> | undefined;
  const heldInputPaint = input && acquireInputPaintHold(target);
  try {
    if (wakePage) {
      const wakePending = bridge.host.onAutomationCommand?.(
        pageId,
        true,
        needsFocus,
      );
      if (wakePending) await wakePending;
    }
    if (mouse || (input && target.pointerFrame)) {
      // A newly loaded hidden tab can acknowledge input before it has a
      // surface that receives pointer events. Later input, including keys,
      // shares that first paint so typing cannot overtake the click. A
      // keyboard-only page never starts a pointer wait.
      const frame = (target.pointerFrame ??= waitForPaintFrame(target, () =>
        contents.debugger.sendCommand("Runtime.evaluate", {
          expression: WAIT_FOR_PAINT,
          awaitPromise: true,
        }),
      ));
      try {
        await frame;
      } catch (error) {
        if (target.pointerFrame === frame) delete target.pointerFrame;
        throw error;
      }
      if (target.pointerFrame !== frame)
        throw new Error("The page navigated before the pointer action.");
    }
    if (wakePage && method.startsWith("Runtime.")) {
      // Most DOM reads return without frames. A pending script may be
      // waiting for requestAnimationFrame (Playwright's stability checks).
      // Give only that command focus, rather than painting on every read.
      focusTimer = setTimeout(() => {
        focusReady = Promise.resolve().then(() =>
          bridge.host.onAutomationCommand?.(pageId, true, true),
        );
        void focusReady.catch(() => undefined);
      }, 32);
      focusTimer.unref();
    }
    // The host must distinguish these events from the person's input.
    if (input)
      bridge.host.onAutomationInput?.(pageId, {
        pointerDown: mouse && params.type === "mousePressed",
        keyDown:
          method === "Input.dispatchKeyEvent" &&
          (params.type === "keyDown" || params.type === "rawKeyDown")
            ? { code: string(params.code), key: string(params.key) }
            : null,
      });
    const result: unknown = await contents.debugger.sendCommand(
      method,
      params,
      binding.nativeSessionId,
    );
    return record(result) ? result : {};
  } finally {
    clearTimeout(focusTimer);
    if (heldInputPaint) scheduleInputPaintRelease(target);
    try {
      if (focusReady) {
        try {
          await focusReady;
        } finally {
          const focusDone = bridge.host.onAutomationCommand?.(
            pageId,
            false,
            true,
          );
          if (focusDone) await focusDone;
        }
      }
    } finally {
      if (wakePage) {
        const wakeDone = bridge.host.onAutomationCommand?.(
          pageId,
          false,
          needsFocus,
        );
        if (wakeDone) await wakeDone;
      }
    }
  }
}

/** Records a host-applied focus-emulation state for one attached tab. */
export function noteFocusEmulation(
  bridge: BridgeState,
  pageId: string,
  enabled: boolean,
): void {
  const target = bridge.targets.get(pageId);
  if (target) target.focusEmulated = enabled;
}

/**
 * Re-apply the host's focus-emulation decision to attached pages whose
 * focus state changed. Unchanged tabs (including pages mid-navigation) are
 * skipped so syncing focus never blocks unrelated work on another tab.
 */
export async function syncFocusEmulation(
  bridge: BridgeState,
  pageId?: string,
): Promise<void> {
  const targets = pageId
    ? [bridge.targets.get(pageId)].filter((target): target is AttachedPage =>
        Boolean(target),
      )
    : [...bridge.targets.values()];
  await Promise.all(
    targets
      .filter((target) => !target.page.contents.isDestroyed())
      .map(async (target) => {
        const enabled = bridge.host.emulateFocus?.(target.page.id) ?? false;
        if (target.focusEmulated === enabled) return;
        target.focusEmulated = enabled;
        try {
          await target.page.contents.debugger.sendCommand(
            "Emulation.setFocusEmulationEnabled",
            { enabled },
          );
        } catch {
          if (target.focusEmulated === enabled) delete target.focusEmulated;
        }
      }),
  );
}
