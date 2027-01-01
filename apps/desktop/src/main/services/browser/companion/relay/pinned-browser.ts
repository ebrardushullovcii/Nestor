import type { CompanionPairedBrowser } from "@nestor/contracts";
import type { RelayState } from "./relay-state";
import { notifyConnectionWaiters, wakeStaleConnectionWaiters } from "./waiters";
import { relayStatus, notifyChanged } from "./status";
import { dropConnection } from "./events";

export function savePin(
  relay: RelayState,
  browser: CompanionPairedBrowser | null,
  first = false,
) {
  const current = relay.options.preference();
  relay.options.savePreference({
    mode:
      first && current.mode === "built_in_only"
        ? "auto_switch_on_issue"
        : current.mode,
    pinnedBrowserId: browser?.id ?? null,
    preferredFamily: browser?.browserFamily ?? null,
    preferredProfileDirectory: browser?.profileDirectory ?? null,
    preferredProfileLabel: browser?.profileLabel ?? null,
  });
}

/**
 * Heal an orphaned `pinnedBrowserId` (for example after moving a database
 * across machines or regenerating `browser-companion-store.json`) so runtime
 * actions and Settings never disagree over a UUID that no longer exists in
 * `CompanionStore`.
 */
export function reconcilePinnedBrowser(relay: RelayState): void {
  const current = relay.options.preference();
  if (!current.pinnedBrowserId) return;
  if (relay.store.get(current.pinnedBrowserId)) return;
  const paired = relay.store.list();
  let replacement: CompanionPairedBrowser | null = null;
  if (paired.length === 1) {
    replacement = paired[0] ?? null;
  } else if (
    paired.length > 1 &&
    current.preferredFamily &&
    current.preferredProfileDirectory
  ) {
    const matches = paired.filter(
      (b) =>
        b.browserFamily === current.preferredFamily &&
        b.profileDirectory === current.preferredProfileDirectory,
    );
    if (matches.length === 1) replacement = matches[0] ?? null;
  }
  try {
    if (replacement) {
      savePin(relay, replacement);
    } else {
      relay.options.savePreference({
        ...current,
        pinnedBrowserId: null,
      });
    }
    wakeStaleConnectionWaiters(relay);
  } catch {
    /* Preference storage can be read-only during shutdown or tests. */
  }
}

export function pinBrowser(relay: RelayState, id: string | null) {
  const browser = id ? relay.store.get(id)?.browser : null;
  if (browser === undefined)
    throw new Error("That browser is no longer paired.");
  if (id) relay.launchCooldownUntil.delete(id);
  savePin(relay, browser);
  wakeStaleConnectionWaiters(relay);
  notifyChanged(relay);
  return relayStatus(relay);
}

export function unpairBrowser(relay: RelayState, id: string) {
  if (relay.options.preference().pinnedBrowserId === id) savePin(relay, null);
  relay.store.remove(id);
  relay.unsupportedMethods.delete(id);
  relay.launchCooldownUntil.delete(id);
  relay.connections.get(id)?.unpaired();
  dropConnection(relay, id);
  notifyConnectionWaiters(relay, id);
  notifyChanged(relay);
  return relayStatus(relay);
}
