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
import { listenForEvents } from "./relay/events";
import { pinBrowser, unpairBrowser } from "./relay/pinned-browser";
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
import { startRelay, closeRelay } from "./relay/open-close";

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
