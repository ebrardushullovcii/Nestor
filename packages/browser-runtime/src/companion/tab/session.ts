import type { CompanionCdpEvent } from "../companion-transport";
import type { TabState } from "./tab-state";
import { checkTab, sendToTab } from "./commands";
import { frameTree } from "./frames";

const autoAttach = {
  autoAttach: true,
  waitForDebuggerOnStart: false,
  flatten: true,
};

export async function attachTab(tab: TabState) {
  const { transport, browserId, tabId, onDetach } = tab.options;
  checkTab(tab);
  tab.unsubscribe.push(
    transport.onTabDetached(browserId, tabId, (event) => {
      if (event.tabId !== tabId) return;
      const closed =
        event.reason === "tab_closed" ||
        event.reason === "browser_disconnected";
      if (closed) {
        tab.tabClosed = true;
        tab.preserveUploadsOnDetach = false;
      } else {
        // The tab remains open in Chrome (e.g. user takeover or debugger bar
        // canceled). Keep staged upload files intact until the tab closes so
        // lazy disk-backed File objects are never clobbered mid-submission.
        tab.preserveUploadsOnDetach = true;
      }
      tab.detached.abort(
        new Error(event.detail ?? "The browser tab was detached."),
      );
      onDetach?.(event);
      void disposeTab(tab, false).catch(() => undefined);
    }),
    transport.onCdpEvent(browserId, tabId, (event) => {
      if (event.tabId === tabId) handleTabEvent(tab, event);
    }),
  );
  await transport.attachDebugger(browserId, tabId);
  await initializeSession(tab);
}

export async function initializeSession(tab: TabState, sessionId?: string) {
  await sendToTab(tab, "Page.enable", {}, sessionId);
  await sendToTab(tab, "Network.enable", {}, sessionId);
  await sendToTab(tab, "Target.setAutoAttach", autoAttach, sessionId);
  if (!sessionId) {
    tab.focusEmulated = true;
    // Keep background tabs unthrottled so mouse events and native form
    // submissions execute immediately without taking OS focus.
    await sendToTab(tab, "Emulation.setFocusEmulationEnabled", {
      enabled: true,
    }).catch(() => undefined);
    const tree = await frameTree(tab).catch(() => null);
    if (tree) {
      tab.mainFrameId = tree.frame.id;
      if (tree.frame.url) tab.url = tree.frame.url;
    }
  }
}

export function notifyActivity(tab: TabState) {
  tab.lastActivityMs = Date.now();
  for (const wake of [...tab.activityWaiters]) wake();
}

export function notifyLoadStopped(tab: TabState) {
  tab.mainFrameLoading = false;
  for (const wake of [...tab.loadStopWaiters]) wake();
}

export function handleTabEvent(tab: TabState, event: CompanionCdpEvent) {
  const { method, params, sessionId } = event;
  if (method.startsWith("Network.")) {
    const frameId = typeof params.frameId === "string" ? params.frameId : "";
    const isMainFrame =
      !sessionId &&
      (!frameId || !tab.mainFrameId || frameId === tab.mainFrameId);
    tab.network.event(event, isMainFrame);
    if (method === "Network.requestWillBeSent") notifyActivity(tab);
  }
  if (!sessionId) {
    if (method === "Page.frameStartedLoading") {
      const frameId = typeof params.frameId === "string" ? params.frameId : "";
      if (!tab.mainFrameId || frameId === tab.mainFrameId) {
        tab.mainFrameLoading = true;
        tab.network.mainDocumentStatus = null;
        notifyActivity(tab);
      }
    } else if (method === "Page.frameNavigated") {
      const frame = params.frame as
        | { id?: string; parentId?: string; url?: string }
        | undefined;
      if (frame && !frame.parentId) {
        if (frame.id) tab.mainFrameId = frame.id;
        if (frame.url) tab.url = frame.url;
        notifyActivity(tab);
        if (tab.focusEmulated) {
          void sendToTab(tab, "Emulation.setFocusEmulationEnabled", {
            enabled: true,
          }).catch(() => undefined);
        }
      }
    } else if (
      method === "Page.frameStoppedLoading" &&
      (!tab.mainFrameId ||
        (typeof params.frameId === "string" ? params.frameId : "") ===
          tab.mainFrameId)
    ) {
      notifyLoadStopped(tab);
    } else if (method === "Page.loadEventFired") {
      notifyLoadStopped(tab);
    }
  }
  if (method === "Target.attachedToTarget") {
    const info = params.targetInfo as {
      type: string;
      parentFrameId?: string;
    };
    if (info.type === "iframe") {
      const id = String(params.sessionId);
      const ready = initializeSession(tab, id).catch((error) => {
        if (tab.targets.has(id)) throw error;
      });
      // The read below awaits this initialization, even if it failed before the read.
      void ready.catch(() => undefined);
      tab.targets.set(id, {
        ...(info.parentFrameId ? { parent: info.parentFrameId } : {}),
        ready,
      });
    }
  }
  if (method === "Target.detachedFromTarget")
    tab.targets.delete(String(params.sessionId));
  if (method === "Page.javascriptDialogOpening") {
    const kind = params.type;
    if (kind === "alert" || kind === "confirm" || kind === "prompt")
      tab.messages.push({
        kind,
        text: String(params.message),
        at: Date.now(),
      });
    void sendToTab(
      tab,
      "Page.handleJavaScriptDialog",
      { accept: false },
      sessionId,
    ).catch(() => undefined);
  }
}

export async function disposeUploads(tab: TabState) {
  const files = [...tab.uploads];
  tab.uploads.clear();
  // A local cleanup error must not replace the application result or
  // cause the caller to replay an action that has already reached the site.
  await Promise.all(
    files.map(async (file) => {
      try {
        await file.dispose();
      } catch {
        console.warn(
          "Unable to remove a temporary Companion upload after tab disposal.",
        );
      }
    }),
  );
}

export async function disposeTab(tab: TabState, close: boolean) {
  const { transport, browserId, tabId } = tab.options;
  for (const off of tab.unsubscribe.splice(0)) off();
  if (!tab.isDetached) {
    if (tab.focusEmulated) {
      tab.focusEmulated = false;
      await transport
        .sendCdp(browserId, tabId, "Emulation.setFocusEmulationEnabled", {
          enabled: false,
        })
        .catch(() => undefined);
    }
    tab.detached.abort();
    // Older Companion workers may wait for the closing page to reply.
    // Dispatch the clear first, but let detach and close release the page.
    void transport.setPageStatus(browserId, tabId, null).catch(() => undefined);
    await transport.detachDebugger(browserId, tabId).catch(() => undefined);
    if (close)
      await transport.closeTab(browserId, tabId).catch(() => undefined);
  }
  if (close) {
    tab.tabClosed = true;
    tab.preserveUploadsOnDetach = false;
  }
  if (tab.preserveUploadsOnDetach && !tab.tabClosed && tab.uploads.size) {
    if (!tab.deferredUploadCloseOff) {
      tab.deferredUploadCloseOff = transport.onTabDetached(
        browserId,
        tabId,
        (event) => {
          if (
            event.tabId !== tabId ||
            (event.reason !== "tab_closed" &&
              event.reason !== "browser_disconnected")
          )
            return;
          tab.tabClosed = true;
          tab.preserveUploadsOnDetach = false;
          tab.deferredUploadCloseOff?.();
          tab.deferredUploadCloseOff = undefined;
          void disposeUploads(tab);
        },
      );
    }
    return;
  }
  tab.deferredUploadCloseOff?.();
  tab.deferredUploadCloseOff = undefined;
  await disposeUploads(tab);
}
