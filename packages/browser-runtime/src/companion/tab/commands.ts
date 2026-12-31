import type { TabState } from "./tab-state";

export function checkTab(tab: TabState) {
  tab.detached.signal.throwIfAborted();
  tab.signal?.throwIfAborted();
  const pin = tab.options.transport.getPinnedState();
  if (!pin.connected || pin.pinnedBrowserId !== tab.options.browserId)
    throw new Error("The selected browser is no longer connected.");
}

export async function sendToTab<T = Record<string, unknown>>(
  tab: TabState,
  method: string,
  params: Record<string, unknown> = {},
  sessionId?: string,
) {
  checkTab(tab);
  const { transport, browserId, tabId } = tab.options;
  const result = await transport
    .sendCdp<T>(browserId, tabId, method, params, sessionId)
    .catch((error: unknown) => {
      if (error instanceof Error && error.name === "CompanionRpcTimeout")
        tab.options.onCommandTimeout?.(error.message);
      throw error;
    });
  checkTab(tab);
  return result;
}

export async function setFocusEmulated(tab: TabState, enabled: boolean) {
  tab.focusEmulated = enabled;
  if (tab.isDetached) return;
  await sendToTab(tab, "Emulation.setFocusEmulationEnabled", { enabled }).catch(
    () => undefined,
  );
}

export async function waitForQuiet(tab: TabState) {
  checkTab(tab);
  const { transport, browserId, tabId } = tab.options;
  await transport
    .waitForNetworkQuiet(browserId, tabId)
    .catch((error: unknown) => {
      if (error instanceof Error && error.name === "CompanionRpcTimeout")
        tab.options.onCommandTimeout?.(error.message);
      throw error;
    });
  checkTab(tab);
}
