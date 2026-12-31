import type { NetworkState } from "./network-state";

export function notifyUploadWaiters(net: NetworkState): void {
  for (const wake of [...net.uploadWaiters]) wake();
}

export function notifyRequestFinished(net: NetworkState, key: string): void {
  net.finishedRequests.add(key);
  const waiters = net.finishWaiters.get(key);
  if (!waiters?.size) return;
  net.finishWaiters.delete(key);
  for (const wake of [...waiters]) wake();
}

export function waitForRequestFinish(
  net: NetworkState,
  key: string,
  timeoutMs: number,
): Promise<void> {
  if (net.finishedRequests.has(key) || timeoutMs <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let waiters = net.finishWaiters.get(key);
    if (!waiters) {
      waiters = new Set();
      net.finishWaiters.set(key, waiters);
    }
    const done = () => {
      clearTimeout(timer);
      waiters?.delete(done);
      if (waiters && waiters.size === 0) net.finishWaiters.delete(key);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    waiters.add(done);
  });
}

export async function readBodyForInspection(
  net: NetworkState,
  key: string,
  requestId: string,
  sessionId: string | undefined,
): Promise<string | null> {
  if (!net.inspectResponseBody) return null;
  if (net.finishedRequests.has(key)) {
    return net.inspectResponseBody(requestId, sessionId).catch(() => null);
  }
  const immediate = await net
    .inspectResponseBody(requestId, sessionId)
    .catch(() => null);
  if (immediate !== null) return immediate;
  // Wait for Network.loadingFinished (or a bounded fallback if the transport
  // does not forward loadingFinished) before giving up on a streaming body.
  await waitForRequestFinish(net, key, 200);
  return net.inspectResponseBody(requestId, sessionId).catch(() => null);
}
