export interface CompanionTabPageStatus {
  state: "running" | "waiting";
  label: string;
  detail?: string;
  actionLabel?: string;
}

export interface CompanionCdpEvent {
  tabId: number;
  method: string;
  params: Record<string, unknown>;
  sessionId?: string;
}

export interface CompanionPersonSendEvent {
  tabId: number;
  pressedAt: number;
  origin?: string;
}

export type CompanionDetachReason =
  | "user_takeover"
  | "debugger_bar_canceled"
  | "tab_closed"
  | "browser_disconnected"
  | "other";

export interface CompanionTabDetachedEvent {
  tabId: number;
  reason: CompanionDetachReason;
  detail?: string;
}

export interface CompanionPinnedState {
  pinnedBrowserId: string | null;
  browserName: string | null;
  profileLabel: string | null;
  connected: boolean;
}

export interface CompanionTempUploadFile {
  path: string;
  dispose: () => Promise<void>;
}

/**
 * Product-generic transport interface between `packages/browser-runtime` and
 * the desktop main-process Nestor Browser Companion relay. Keeps Electron and
 * WebSocket server details strictly inside `apps/desktop`.
 */
export interface CompanionTransport {
  getPinnedState(): CompanionPinnedState;
  ensurePinnedConnected?(options?: {
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<CompanionPinnedState>;
  createTab(options: {
    browserId: string;
    url?: string;
    group?: string;
    keepOpen?: boolean;
    muted?: boolean;
    windowOf?: number;
  }): Promise<{ tabId: number; windowId: number }>;
  closeTab(browserId: string, tabId: number): Promise<void>;
  focusTab(browserId: string, tabId: number): Promise<void>;
  attachDebugger(browserId: string, tabId: number): Promise<void>;
  detachDebugger(browserId: string, tabId: number): Promise<void>;
  /** Convert compositor pixels to CSS pixels, cropping locally in the host.
   * Never give the page a copy of an image containing other origins. */
  formatViewportPng?(
    this: void,
    png: string,
    viewport: { width: number; height: number },
    clip?: { x: number; y: number; width: number; height: number },
  ): Promise<string>;
  sendCdp<T = Record<string, unknown>>(
    browserId: string,
    tabId: number,
    method: string,
    params?: Record<string, unknown>,
    sessionId?: string,
  ): Promise<T>;
  setPageStatus(
    browserId: string,
    tabId: number,
    status: CompanionTabPageStatus | null,
  ): Promise<void>;
  waitForNetworkQuiet(
    browserId: string,
    tabId: number,
    timeoutMs?: number,
  ): Promise<void>;
  writeVerifiedTempUploadFile(input: {
    fileName: string;
    bytes: Uint8Array;
    sha256: string;
  }): Promise<CompanionTempUploadFile>;
  onPopup?(
    browserId: string,
    listener: (openerId: number, tabId: number, url: string) => void,
  ): () => void;
  tabPages?(
    browserId: string,
    ids: number[],
  ): Promise<Record<string, { url: string; title: string }>>;
  onCdpEvent(
    browserId: string,
    tabId: number,
    listener: (event: CompanionCdpEvent) => void,
  ): () => void;
  onTabDetached(
    browserId: string,
    tabId: number,
    listener: (event: CompanionTabDetachedEvent) => void,
  ): () => void;
  onPageContinue(
    browserId: string,
    tabId: number,
    listener: () => void,
  ): () => void;
  watchPersonSend?(
    browserId: string,
    tabId: number,
    enabled: boolean,
  ): Promise<void>;
  onPersonSendPressed?(
    browserId: string,
    tabId: number,
    listener: (event: CompanionPersonSendEvent) => void,
  ): () => void;
}
