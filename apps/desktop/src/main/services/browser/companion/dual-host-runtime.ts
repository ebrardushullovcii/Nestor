import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  createCompanionBrowserRuntime,
  createDualHostBrowserRuntime,
  type BrowserSessionRuntime,
} from "@nestor/browser-runtime";
import type { ExternalBrowserPreference } from "@nestor/contracts";
import { createCompanionTransport } from "./companion-transport-adapter";
import {
  getLoadedCompanionRelay,
  loadCompanionRelay,
} from "./load-companion-relay";

export async function withCompanionBrowser(
  builtIn: BrowserSessionRuntime,
  userData: string,
  getPreference: () => ExternalBrowserPreference,
  onPageContinue: (key: string) => void,
) {
  // Previously paired browsers reconnect without opening Settings. A first
  // pairing starts the same singleton through IPC, even mid-session.
  if (
    getPreference().pinnedBrowserId ||
    existsSync(join(userData, "browser-companion-store.json"))
  ) {
    try {
      await loadCompanionRelay();
    } catch {
      // Keep the built-in browser available. The companion stays offline
      // until the next explicit status request retries relay startup.
      console.warn("[Desktop] Could not start the browser companion relay.");
    }
  }
  const transport = createCompanionTransport(
    {
      getPinnedState() {
        const relay = getLoadedCompanionRelay();
        if (relay) return relay.getPinnedState();
        const { pinnedBrowserId, preferredProfileLabel } = getPreference();
        return {
          pinnedBrowserId,
          profileLabel: preferredProfileLabel,
          browserName: null,
          connected: false,
        };
      },
      async ensurePinnedConnected(options) {
        const current = getLoadedCompanionRelay();
        if (current) return current.ensurePinnedConnected(options);
        const { pinnedBrowserId, preferredProfileLabel } = getPreference();
        const offline = {
          pinnedBrowserId,
          profileLabel: preferredProfileLabel,
          browserName: null,
          connected: false,
        };
        if (!pinnedBrowserId || options?.signal?.aborted) return offline;
        try {
          const relay = await loadCompanionRelay();
          return await relay.ensurePinnedConnected(options);
        } catch {
          const latest = getPreference();
          return {
            pinnedBrowserId: latest.pinnedBrowserId,
            profileLabel: latest.preferredProfileLabel,
            browserName: null,
            connected: false,
          };
        }
      },
      async rpc(...args) {
        return (await loadCompanionRelay()).rpc(...args);
      },
      onEvent(...args) {
        const relay = getLoadedCompanionRelay();
        if (!relay) throw new Error("The paired browser is offline.");
        return relay.onEvent(...args);
      },
      reportExtensionMethodUnsupported(browserId, method) {
        getLoadedCompanionRelay()?.reportExtensionMethodUnsupported(
          browserId,
          method,
        );
      },
    },
    userData,
  );
  return createDualHostBrowserRuntime({
    builtIn,
    getPreference,
    companion: createCompanionBrowserRuntime({ transport, onPageContinue }),
  });
}
