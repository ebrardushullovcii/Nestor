import { createConnectionIdleTimeout } from "@nestor/core";
import type { BrowserState } from "../embedded-browser-state";
import { syncTabLifecycle, noteAutomationCommand } from "./tab-sleep";

/**
 * Runs `script` in one tab and returns its value along with the tab's
 * address. Reads only; used to check a parked tab without automation.
 */
export async function readTab<T>(
  state: BrowserState,
  tabId: string,
  script: string,
  frameTreeNodeId?: number,
): Promise<{ url: string; value: T } | null> {
  const page = state.pageMap.get(tabId);
  if (!page || page.contents.isDestroyed() || page.contents.isLoading())
    return null;
  const frame =
    frameTreeNodeId === undefined
      ? null
      : page.contents.mainFrame.framesInSubtree.find(
          (candidate) => candidate.frameTreeNodeId === frameTreeNodeId,
        );
  if (frameTreeNodeId !== undefined && !frame) return null;
  const url = frame ? frame.url : page.contents.getURL();
  await noteAutomationCommand(state, tabId, true, false);
  const idle = createConnectionIdleTimeout(15_000);
  const progress = (_event: Electron.Event, method: string) => {
    if (
      [
        "Network.dataReceived",
        "Network.responseReceived",
        "Network.loadingFinished",
        "DOM.documentUpdated",
      ].includes(method)
    )
      idle.progress();
  };
  page.contents.debugger.on?.("message", progress);
  let rejectIdle!: () => void;
  const silent = new Promise<never>((_resolve, reject) => {
    rejectIdle = () =>
      reject(new Error("The page connection stopped responding."));
    idle.signal.addEventListener("abort", rejectIdle, { once: true });
  });
  try {
    const value = (await Promise.race([
      frame
        ? frame.executeJavaScript(script, false)
        : page.contents.executeJavaScript(script, false),
      silent,
    ])) as T;
    return { url, value };
  } finally {
    idle.cleanup();
    idle.signal.removeEventListener("abort", rejectIdle);
    page.contents.debugger.off?.("message", progress);
    await noteAutomationCommand(state, tabId, false, false);
    syncTabLifecycle(state, page);
  }
}
