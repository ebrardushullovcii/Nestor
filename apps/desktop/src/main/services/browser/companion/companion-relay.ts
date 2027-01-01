import type { CompanionPinnedState } from "@nestor/browser-runtime";
import type {
  CompanionLaunchProfileInput,
  CompanionLaunchResult,
  CompanionStatus,
  CompanionTestConnectionResult,
} from "@nestor/contracts";
import type { Params } from "./companion-rpc";
import {
  type EventListener,
  type RelayOptions,
  RelayState,
} from "./relay/relay-state";
import {
  relayStatus,
  listenForStatus,
  notifyChanged,
  getPinnedState,
  reportExtensionMethodUnsupported,
} from "./relay/status";
import { listenForEvents, dropConnection } from "./relay/events";
import {
  pinBrowser,
  unpairBrowser,
  reconcilePinnedBrowser,
} from "./relay/pinned-browser";
import {
  freshStatus,
  startPairing,
  cancelPairing,
  launchProfile,
  revealExtensionFolder,
} from "./relay/profiles";
import { ensurePinnedConnected } from "./relay/ensure-connected";
import {
  openMeeting,
  openPersonalHandoff,
  testConnection,
  callExtension,
} from "./relay/calls";

import { serveCompanion } from "./companion-server";
import { notifyAllConnectionWaiters } from "./relay/waiters";
import { acceptBrowser } from "./relay/accept-browser";

export class CompanionRelay {
  private readonly relay: RelayState;

  constructor(options: RelayOptions) {
    const relay = new RelayState(options, () => {
      options.placeOffer?.(relay.auth.offer);
      notifyChanged(relay);
    });
    this.relay = relay;
  }

  async start(): Promise<this> {
    await startRelay(this.relay);
    return this;
  }

  openMeeting(id: string, receive: (value: unknown) => void) {
    return openMeeting(this.relay, id, receive);
  }

  close() {
    return closeRelay(this.relay);
  }

  pinBrowser(id: string | null) {
    return pinBrowser(this.relay, id);
  }

  unpairBrowser(id: string) {
    return unpairBrowser(this.relay, id);
  }

  getPinnedState(): CompanionPinnedState {
    return getPinnedState(this.relay);
  }

  ensurePinnedConnected(options?: {
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<CompanionPinnedState> {
    return ensurePinnedConnected(this.relay, options);
  }

  reportExtensionMethodUnsupported(browserId: string, method: string) {
    return reportExtensionMethodUnsupported(this.relay, browserId, method);
  }

  status(): CompanionStatus {
    return relayStatus(this.relay);
  }

  getStatus() {
    return freshStatus(this.relay);
  }

  startPairing(key?: string | null) {
    return startPairing(this.relay, key);
  }

  cancelPairing() {
    return cancelPairing(this.relay);
  }

  launchProfile(
    input: CompanionLaunchProfileInput,
  ): Promise<CompanionLaunchResult> {
    return launchProfile(this.relay, input);
  }

  revealExtensionFolder(): Promise<CompanionLaunchResult> {
    return revealExtensionFolder(this.relay);
  }

  openPersonalHandoff(taskId: number, url: string): Promise<boolean> {
    return openPersonalHandoff(this.relay, taskId, url);
  }

  testConnection(
    browserId?: string | null,
  ): Promise<CompanionTestConnectionResult> {
    return testConnection(this.relay, browserId);
  }

  rpc(id: string, method: string, params?: Params, timeoutMs?: number) {
    return callExtension(this.relay, id, method, params, timeoutMs);
  }

  onEvent(id: string, listener: EventListener) {
    return listenForEvents(this.relay, id, listener);
  }

  onStatusChanged(listener: (status: CompanionStatus) => void) {
    return listenForStatus(this.relay, listener);
  }

  notify() {
    return notifyChanged(this.relay);
  }
}

// A running extension can be between relay probes when Nestor starts. Allow
// one unopened-socket backoff (3 s + 25% jitter) and its 800 ms probe.
// This interval starts when the server binds, never when a job starts.
const STARTUP_RECONNECT_MS = 4_600;

async function startRelay(relay: RelayState) {
  relay.server = await serveCompanion(
    () => !!relay.auth.pairing,
    (socket, endpoint) => acceptBrowser(relay, socket, endpoint),
    relay.options.personal,
  );
  reconcilePinnedBrowser(relay);
  const browserId = relay.options.preference().pinnedBrowserId;
  relay.reconnecting =
    browserId && relay.store.get(browserId)
      ? { browserId, until: Date.now() + STARTUP_RECONNECT_MS }
      : undefined;
}

async function closeRelay(relay: RelayState) {
  const server = relay.server;
  relay.server = null;
  relay.changes.clear();
  relay.auth.cancel();
  for (const id of relay.connections.keys()) dropConnection(relay, id);
  relay.listeners.clear();
  relay.unsupportedMethods.clear();
  relay.ensureAttempts.clear();
  relay.launchCooldownUntil.clear();
  notifyAllConnectionWaiters(relay);
  await server?.close();
}
