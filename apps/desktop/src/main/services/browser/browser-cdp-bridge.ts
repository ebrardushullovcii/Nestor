import type { BrowserCdpPage, BrowserCdpHost } from "./cdp-bridge/protocol";
import { BridgeState } from "./cdp-bridge/bridge-state";
import { releasePage, reclaimPage } from "./cdp-bridge/pages";
import {
  waitForToken,
  noteFocusEmulation,
  syncFocusEmulation,
} from "./cdp-bridge/forward";
import { openConnection, closeConnection } from "./cdp-bridge/connection";

/**
 * A single-client, authenticated CDP endpoint for app-owned browser pages only.
 * Electron's app-wide remote-debugging port is never enabled. Browser/Target
 * commands are implemented here; page commands use that page's Debugger API.
 * The app renderer is not a target and cannot be attached by guessing an id.
 */
export class BrowserCdpBridge {
  private readonly bridge: BridgeState;

  constructor(host: BrowserCdpHost) {
    this.bridge = new BridgeState(host);
  }

  waitForToken(
    token: string,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<string | null> {
    return waitForToken(this.bridge, token, timeoutMs, signal);
  }

  releasePage(id: string): void {
    return releasePage(this.bridge, id);
  }

  reclaimPage(page: BrowserCdpPage): Promise<void> {
    return reclaimPage(this.bridge, page);
  }

  start(): Promise<{
    endpoint: string;
    headers: Record<string, string>;
  }> {
    return openConnection(this.bridge);
  }

  noteFocusEmulation(pageId: string, enabled: boolean): void {
    return noteFocusEmulation(this.bridge, pageId, enabled);
  }

  syncFocusEmulation(pageId?: string): Promise<void> {
    return syncFocusEmulation(this.bridge, pageId);
  }

  close(): void {
    return closeConnection(this.bridge);
  }
}
