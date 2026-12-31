import { serveCompanion } from "../companion-server";
import type { RelayState } from "./relay-state";
import { notifyAllConnectionWaiters } from "./waiters";
import { dropConnection } from "./events";
import { reconcilePinnedBrowser } from "./pinned-browser";
import { acceptBrowser } from "./accept-browser";

// A running extension can be between relay probes when Nestor starts. Allow
// one unopened-socket backoff (3 s + 25% jitter) and its 800 ms probe.
// This interval starts when the server binds, never when a job starts.
const STARTUP_RECONNECT_MS = 4_600;

export async function startRelay(relay: RelayState) {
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

export async function closeRelay(relay: RelayState) {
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
