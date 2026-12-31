import type { RelayState } from "./relay-state";

export function notifyConnectionWaiters(relay: RelayState, id: string) {
  const waiters = relay.connectionWaiters.get(id);
  if (!waiters) return;
  for (const wake of [...waiters]) wake();
}

export function wakeStaleConnectionWaiters(relay: RelayState) {
  const pinnedId = relay.options.preference().pinnedBrowserId;
  for (const id of [...relay.connectionWaiters.keys()]) {
    if (id !== pinnedId) notifyConnectionWaiters(relay, id);
  }
}

export function notifyAllConnectionWaiters(relay: RelayState) {
  for (const id of [...relay.connectionWaiters.keys()])
    notifyConnectionWaiters(relay, id);
}
