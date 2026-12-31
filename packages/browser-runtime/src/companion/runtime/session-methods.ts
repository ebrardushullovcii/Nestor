import type { BrowserSessionState, JobSource } from "@nestor/contracts";
import {
  pinnedLabel,
  offlineDetail,
  type ReconnectOptions,
  reconnectPinned,
} from "./pinned-browser";
import type { CompanionBrowserRuntime } from "./companion-options";
import type { CompanionState } from "./companion-state";
import { releaseBinding } from "./bindings";

export function getPinnedState(runtime: CompanionState) {
  return runtime.transport.getPinnedState();
}

export function ensurePinnedConnected(
  runtime: CompanionState,
  options?: ReconnectOptions,
) {
  return reconnectPinned(runtime.transport, options);
}

export function readSessionState(
  runtime: CompanionState,
  source: JobSource,
): Promise<BrowserSessionState> {
  const state = getPinnedState(runtime);
  const ready = state.connected && !!state.pinnedBrowserId;
  return Promise.resolve({
    source,
    driver: "chrome_profile_agent",
    label: pinnedLabel(state),
    status: ready ? "ready" : "blocked",
    detail: ready ? null : offlineDetail(state),
    lastCheckedAt: new Date().toISOString(),
  });
}

export async function closeEverything(runtime: CompanionState) {
  await runtime.discovery.close();
  await Promise.all(
    [...runtime.bindings.keys()].map((key) => releaseBinding(runtime, key)),
  );
}

/** Connecting to the person's browser and describing it. */
export function createSessionMethods(
  runtime: CompanionState,
): Pick<
  CompanionBrowserRuntime,
  | "getPinnedState"
  | "ensurePinnedConnected"
  | "close"
  | "getSessionState"
  | "openSession"
  | "closeSession"
> {
  return {
    getPinnedState: (...args) => getPinnedState(runtime, ...args),
    ensurePinnedConnected: (...args) => ensurePinnedConnected(runtime, ...args),
    close: (...args) => closeEverything(runtime, ...args),
    getSessionState: (...args) => readSessionState(runtime, ...args),
    async openSession(source, options) {
      const initial = getPinnedState(runtime);
      if (!initial.connected && initial.pinnedBrowserId)
        await ensurePinnedConnected(runtime);
      const state = await readSessionState(runtime, source);
      if (state.status === "ready" && options?.targetUrl) {
        const pin = getPinnedState(runtime);
        if (
          !pin.pinnedBrowserId ||
          !pin.connected ||
          pin.pinnedBrowserId !== initial.pinnedBrowserId
        )
          return {
            ...state,
            status: "blocked",
            detail: offlineDetail(initial),
          };
        const { tabId } = await runtime.transport.createTab({
          browserId: pin.pinnedBrowserId,
          url: options.targetUrl,
          keepOpen: true,
        });
        await runtime.transport.focusTab(pin.pinnedBrowserId, tabId);
      }
      return state;
    },
    async closeSession(source) {
      if (runtime.bindings.size || runtime.discovery.hasPages())
        return readSessionState(runtime, source);
      await closeEverything(runtime);
      return {
        ...(await readSessionState(runtime, source)),
        status: "unknown",
      };
    },
  };
}
