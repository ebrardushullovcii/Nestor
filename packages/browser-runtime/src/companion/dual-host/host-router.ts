import { AsyncLocalStorage } from "node:async_hooks";
import type { ExternalBrowserPreference, JobSource } from "@nestor/contracts";
import type { ExecuteApplicationFlowInput } from "../../shared/runtime-types";
import type { CompanionPinnedState } from "../companion-transport";
import { offlineDetail } from "../runtime/pinned-browser";
import type { Host, DualHostBrowserRuntimeOptions } from "./dual-host-options";
import { sent } from "./switch-rules";

/** Which of the two browsers holds each application, and whether a send was already tried in it. */
export function createHostRouter({
  builtIn,
  companion,
  getPreference,
  onAutoSwitch,
}: DualHostBrowserRuntimeOptions) {
  const bindingHost = new Map<string, Host>();
  const sendAttempted = new Map<string, symbol | "native">();
  const scope = new AsyncLocalStorage<string>();
  const hosts = { built_in: builtIn, companion };
  // A native press in a retained built-in tab also consumes the switch opportunity.
  const off = builtIn.onApplicationSendPressed?.(({ resultId }) =>
    sendAttempted.set(resultId, "native"),
  );
  return {
    builtIn,
    companion,
    getPreference,
    onAutoSwitch,
    bindingHost,
    sendAttempted,
    scope,
    hosts,
    off,
  };
}

export type HostRouter = ReturnType<typeof createHostRouter>;

export function keyOf(router: HostRouter, source: JobSource, key?: string) {
  return key ?? router.scope.getStore() ?? source;
}

export function hostOf(router: HostRouter, source: JobSource, key?: string) {
  return (
    router.bindingHost.get(keyOf(router, source, key)) ??
    (router.getPreference().mode === "always_external"
      ? "companion"
      : "built_in")
  );
}

export function browserOf(router: HostRouter, source: JobSource, key?: string) {
  return router.hosts[hostOf(router, source, key)];
}

export function markSendAttempted(router: HostRouter, key: string) {
  if (router.sendAttempted.get(key) !== "native")
    router.sendAttempted.set(key, Symbol());
}

export function trackSends(
  router: HostRouter,
  input: ExecuteApplicationFlowInput,
  key: string,
  companion: Parameters<
    ExecuteApplicationFlowInput["prepareApplicationForm"]
  >[0]["companion"],
): ExecuteApplicationFlowInput {
  return {
    ...input,
    async prepareApplicationForm(args) {
      // The continuation of an existing send can use the generic press hand.
      const session = new Proxy(args.session, {
        get(target, property, receiver) {
          if (property !== "clickElement")
            return Reflect.get(target, property, receiver) as unknown;
          return (ref: string, options?: { applicationSend: boolean }) => {
            if (options?.applicationSend) markSendAttempted(router, key);
            return target.clickElement(ref, options);
          };
        },
      });
      const result = await input.prepareApplicationForm({
        ...args,
        session,
        ...(companion ? { companion } : {}),
      });
      if (sent(result)) markSendAttempted(router, key);
      return result;
    },
  };
}

export function moveBinding(
  router: HostRouter,
  previous: string,
  next: string,
  owner: Host,
) {
  router.bindingHost.delete(previous);
  router.bindingHost.set(next, owner);
  if (router.sendAttempted.get(previous) === "native")
    router.sendAttempted.set(next, "native");
  else if (router.sendAttempted.has(previous)) markSendAttempted(router, next);
}

export function pinAccess(
  router: HostRouter,
  preference: ExternalBrowserPreference,
  signal?: AbortSignal,
) {
  const matchesPreference = (pin: CompanionPinnedState) => {
    const latestPreference = router.getPreference();
    return Boolean(
      pin.pinnedBrowserId &&
      (!preference.pinnedBrowserId ||
        preference.pinnedBrowserId === pin.pinnedBrowserId) &&
      (!latestPreference.pinnedBrowserId ||
        latestPreference.pinnedBrowserId === pin.pinnedBrowserId),
    );
  };
  const online = (pin = router.companion.getPinnedState()) =>
    pin.connected && matchesPreference(pin) ? pin : null;
  const ensureOnline = async () => {
    const current = router.companion.getPinnedState();
    if (online(current)) return current;
    if (
      !matchesPreference(current) ||
      !router.companion.ensurePinnedConnected ||
      signal?.aborted
    )
      return null;
    const next = await router.companion.ensurePinnedConnected({ signal });
    if (signal?.aborted) return null;
    return online(next);
  };
  const unavailable = () => {
    const state = router.companion.getPinnedState();
    const latestPreference = router.getPreference();
    return (preference.pinnedBrowserId &&
      state.pinnedBrowserId !== preference.pinnedBrowserId) ||
      (latestPreference.pinnedBrowserId &&
        state.pinnedBrowserId !== latestPreference.pinnedBrowserId)
      ? "The pinned profile changed. Select the browser profile for this application and try again."
      : offlineDetail(state);
  };
  return { online, ensureOnline, unavailable };
}
