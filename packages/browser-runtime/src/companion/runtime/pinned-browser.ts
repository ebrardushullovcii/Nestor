import type {
  CompanionTransport,
  CompanionPinnedState,
} from "../companion-transport";

export function pinnedLabel(state: CompanionPinnedState) {
  return [
    state.browserName || state.pinnedBrowserId || "your selected browser",
    state.profileLabel,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function offlineDetail(state: CompanionPinnedState) {
  return state.pinnedBrowserId
    ? `The pinned browser (${pinnedLabel(state)}) is closed or disconnected. Open that profile with Nestor Companion enabled, then try again.`
    : "Select a paired browser profile in Settings, then try again.";
}

export interface ReconnectOptions {
  timeoutMs?: number | undefined;
  signal?: AbortSignal | undefined;
}

export async function reconnectPinned(
  transport: CompanionTransport,
  options?: ReconnectOptions,
): Promise<CompanionPinnedState> {
  const current = transport.getPinnedState();
  if (current.connected && current.pinnedBrowserId) return current;
  if (
    !current.pinnedBrowserId ||
    !transport.ensurePinnedConnected ||
    options?.signal?.aborted
  )
    return current;
  return transport.ensurePinnedConnected(options);
}
