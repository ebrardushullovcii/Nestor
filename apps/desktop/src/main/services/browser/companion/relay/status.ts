import type { CompanionPinnedState } from "@nestor/browser-runtime";
import type { CompanionStatus } from "@nestor/contracts";
import { evaluateCompanionBrowserUpdate } from "../companion-build-info";
import type { RelayState } from "./relay-state";
import { wakeStaleConnectionWaiters } from "./waiters";

export function getPinnedState(relay: RelayState): CompanionPinnedState {
  const { pinnedBrowserId } = relay.options.preference();
  const browser = pinnedBrowserId
    ? relay.store.get(pinnedBrowserId)?.browser
    : null;
  return {
    pinnedBrowserId,
    browserName: browser?.name ?? null,
    profileLabel: browser?.profileLabel ?? null,
    connected: !!browser && relay.connections.has(browser.id),
  };
}

export function reportExtensionMethodUnsupported(
  relay: RelayState,
  browserId: string,
  method: string,
) {
  if (!relay.connections.has(browserId)) return;
  const trimmed = method.trim().slice(0, 80);
  if (!trimmed) return;
  const methods = relay.unsupportedMethods.get(browserId) ?? new Set<string>();
  const had = methods.has(trimmed);
  methods.add(trimmed);
  relay.unsupportedMethods.set(browserId, methods);
  if (!had) notifyChanged(relay);
}

export function relayStatus(relay: RelayState): CompanionStatus {
  const { pinnedBrowserId, connected } = getPinnedState(relay);
  const expected = relay.options.expectedBuildInfo?.() ?? null;
  return {
    relayRunning: !!relay.server,
    relayPort: relay.server?.port ?? null,
    extensionAvailable: relay.options.extensionAvailable?.() ?? false,
    expectedExtensionBuildId: expected?.buildId ?? null,
    pairing: relay.auth.pairing,
    detectedProfiles: Array.from(
      relay.profiles.values(),
      ({ profile }) => profile,
    ),
    pinnedBrowserId,
    pinnedBrowserOnline: connected,
    pairedBrowsers: relay.store.list().map((browser) => {
      const isConnected = relay.connections.has(browser.id);
      const update = evaluateCompanionBrowserUpdate({
        browser,
        connected: isConnected,
        expected,
        unsupportedMethods: relay.unsupportedMethods.get(browser.id),
      });
      return {
        ...browser,
        connected: isConnected,
        activeTabCount: relay.connections.get(browser.id)?.tabs.size ?? 0,
        updateRequired: update.updateRequired,
        updateReason: update.updateReason,
      };
    }),
  };
}

export function listenForStatus(
  relay: RelayState,
  listener: (status: CompanionStatus) => void,
) {
  relay.changes.add(listener);
  return () => relay.changes.delete(listener);
}

export function notifyChanged(relay: RelayState) {
  const pinned = relay.options.preference().pinnedBrowserId;
  if (
    relay.meeting &&
    (!pinned || relay.connections.get(pinned) !== relay.meeting.connection)
  )
    relay.meeting.end();
  wakeStaleConnectionWaiters(relay);
  // Consuming a code, saving the pin and installing the socket happen in
  // one turn. Settings must see them together to identify the new browser.
  if (!relay.changes.size || relay.notificationPending) return;
  relay.notificationPending = true;
  queueMicrotask(() => {
    relay.notificationPending = false;
    if (!relay.changes.size) return;
    const status = relayStatus(relay);
    for (const listener of relay.changes) listener(status);
  });
}
