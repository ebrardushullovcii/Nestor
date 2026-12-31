import type { CompanionPinnedState } from "@nestor/browser-runtime";
import type { ExternalBrowserFamily } from "@nestor/contracts";
import type { RelayState } from "./relay-state";
import { getPinnedState } from "./status";
import {
  refreshProfiles,
  resolveLaunchTarget,
  findProfileDescriptor,
} from "./profiles";

export async function ensurePinnedConnected(
  relay: RelayState,
  options?: {
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
  },
): Promise<CompanionPinnedState> {
  const initial = getPinnedState(relay);
  const browserId = initial.pinnedBrowserId;
  if (!browserId || initial.connected) return initial;
  if (!relay.server || options?.signal?.aborted) return initial;

  const timeoutMs = Math.max(0, options?.timeoutMs ?? relay.ensureTimeoutMs);
  const deadlineMs = Date.now() + timeoutMs;
  const reconnect = relay.reconnecting;
  if (reconnect?.browserId === browserId && Date.now() < reconnect.until) {
    const server = relay.server;
    await waitForPinnedBrowser(
      relay,
      browserId,
      Math.min(reconnect.until, deadlineMs),
      options?.signal,
    );
    const pin = getPinnedState(relay);
    if (
      relay.server !== server ||
      pin.pinnedBrowserId !== browserId ||
      pin.connected ||
      options?.signal?.aborted ||
      Date.now() >= deadlineMs
    )
      return pin;
  }
  let attempt = relay.ensureAttempts.get(browserId);
  if (!attempt) {
    const cooldownUntil = relay.launchCooldownUntil.get(browserId) ?? 0;
    if (Date.now() < cooldownUntil) return getPinnedState(relay);
    const target = resolveLaunchTarget(relay, browserId);
    if (!target) return getPinnedState(relay);
    attempt = {
      browserId,
      launchPromise: launchPinnedTarget(relay, browserId, target),
      waiters: 0,
      failed: false,
    };
    relay.ensureAttempts.set(browserId, attempt);
  }

  attempt.waiters += 1;
  try {
    const launched = await awaitLaunchOutcome(
      relay,
      browserId,
      attempt.launchPromise,
      deadlineMs,
      options?.signal,
    );
    if (!launched) {
      if (!options?.signal?.aborted && !relay.connections.has(browserId))
        attempt.failed = true;
      return getPinnedState(relay);
    }
    await waitForPinnedBrowser(relay, browserId, deadlineMs, options?.signal);
    const finalState = getPinnedState(relay);
    if (
      !finalState.connected &&
      !options?.signal?.aborted &&
      relay.server &&
      finalState.pinnedBrowserId === browserId
    )
      attempt.failed = true;
    return finalState;
  } finally {
    attempt.waiters -= 1;
    if (
      attempt.waiters === 0 &&
      relay.ensureAttempts.get(browserId) === attempt
    ) {
      relay.ensureAttempts.delete(browserId);
      if (attempt.failed && !relay.connections.has(browserId))
        relay.launchCooldownUntil.set(
          browserId,
          Date.now() + relay.launchCooldownMs,
        );
    }
  }
}

export async function launchPinnedTarget(
  relay: RelayState,
  browserId: string,
  target: { family: ExternalBrowserFamily; profileDirectory: string },
): Promise<boolean> {
  try {
    let descriptor = findProfileDescriptor(relay, target);
    if (!descriptor && relay.options.profiles) {
      await refreshProfiles(relay);
      descriptor = findProfileDescriptor(relay, target);
    }
    if (!relay.server) return false;
    if (getPinnedState(relay).pinnedBrowserId !== browserId) return false;
    if (relay.connections.has(browserId)) return true;
    if (!descriptor || !descriptor.executable) return false;
    const result = await relay.launch(descriptor, { background: true });
    return result.launched;
  } catch {
    return false;
  }
}

export function awaitLaunchOutcome(
  relay: RelayState,
  browserId: string,
  launchPromise: Promise<boolean>,
  deadlineMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  if (relay.connections.has(browserId)) return Promise.resolve(true);
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0 || signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const waiters =
      relay.connectionWaiters.get(browserId) ?? new Set<() => void>();
    relay.connectionWaiters.set(browserId, waiters);
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      waiters.delete(onWake);
      if (!waiters.size && relay.connectionWaiters.get(browserId) === waiters)
        relay.connectionWaiters.delete(browserId);
      resolve(value);
    };
    const onAbort = () => finish(false);
    const onWake = () => {
      if (
        !relay.server ||
        getPinnedState(relay).pinnedBrowserId !== browserId ||
        relay.connections.has(browserId)
      )
        finish(relay.connections.has(browserId));
    };
    const timer = setTimeout(() => finish(false), remainingMs);
    timer.unref();
    waiters.add(onWake);
    signal?.addEventListener("abort", onAbort, { once: true });
    void launchPromise.then(
      (ok) => finish(ok),
      () => finish(false),
    );
  });
}

export function waitForPinnedBrowser(
  relay: RelayState,
  browserId: string,
  deadlineMs: number,
  signal?: AbortSignal,
): Promise<void> {
  const done = () =>
    !relay.server ||
    signal?.aborted ||
    getPinnedState(relay).pinnedBrowserId !== browserId ||
    relay.connections.has(browserId);
  if (done()) return Promise.resolve();
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const waiters =
      relay.connectionWaiters.get(browserId) ?? new Set<() => void>();
    relay.connectionWaiters.set(browserId, waiters);
    const finish = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", finish);
      waiters.delete(onWake);
      if (!waiters.size && relay.connectionWaiters.get(browserId) === waiters)
        relay.connectionWaiters.delete(browserId);
      resolve();
    };
    const onWake = () => {
      if (done()) finish();
    };
    const timer = setTimeout(finish, remainingMs);
    timer.unref();
    waiters.add(onWake);
    signal?.addEventListener("abort", finish, { once: true });
  });
}
