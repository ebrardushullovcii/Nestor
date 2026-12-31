import { whileActive } from "../while-active";
import type { ApplyExecutionResult, JobSource } from "@nestor/contracts";
import { createCompanionCdpPage } from "../companion-cdp-page";
import type {
  CompanionTabDetachedEvent,
  CompanionTabPageStatus,
} from "../companion-transport";
import type { Binding, CompanionState } from "./companion-state";

import { holdForPerson } from "./person-sends";

export function requireBinding(runtime: CompanionState, key?: string) {
  const binding =
    key === undefined && runtime.bindings.size === 1
      ? runtime.bindings.values().next().value
      : runtime.bindings.get(key ?? "");
  if (!binding) throw new Error("This application page is no longer open.");
  binding.page.active.check();
  return binding;
}

export async function showPageStatus(
  runtime: CompanionState,
  binding: Binding,
  value: CompanionTabPageStatus | null,
) {
  if (binding.controller.signal.aborted) return Promise.resolve();
  const tab = binding.page.active;
  binding.waitingStatus = value?.state === "waiting" ? value : null;
  if (binding.statusTab !== tab.id) {
    const previous = binding.statusTab;
    binding.unsubscribe();
    binding.statusTab = tab.id;
    binding.unsubscribe = runtime.transport.onPageContinue(
      binding.browserId,
      tab.id,
      () => {
        if (
          binding.waitingStatus &&
          !binding.working &&
          !binding.controller.signal.aborted
        )
          void Promise.resolve(runtime.onPageContinue?.(binding.key)).catch(
            () => undefined,
          );
      },
    );
    if (previous !== undefined)
      await runtime.transport
        .setPageStatus(binding.browserId, previous, null)
        .catch(() => undefined);
  }
  // Waiting and cleanup use the extension directly. A stalled debugger
  // must not keep the person from seeing the handoff or using Continue.
  if (tab !== binding.page.primary)
    void binding.page.primary.setFocusEmulated(false);
  if (value?.state === "running") await tab.setFocusEmulated(true);
  else void tab.setFocusEmulated(false);
  if (binding.controller.signal.aborted || tab !== binding.page.active) return;
  await runtime.transport.setPageStatus(binding.browserId, tab.id, value);
}

export async function releaseBinding(
  runtime: CompanionState,
  key: string,
  close = true,
) {
  const binding = runtime.bindings.get(key);
  if (!binding) return;
  runtime.bindings.delete(key);
  if (!binding.page.issued.size) runtime.issuedByKey.delete(key);
  binding.unsubscribe();
  binding.personSends?.off();
  binding.controller.abort();
  await binding.page.dispose(close);
}

export function moveBinding(
  runtime: CompanionState,
  _source: JobSource,
  previous: string,
  next: string,
) {
  const binding = runtime.bindings.get(previous);
  if (!binding || (previous !== next && runtime.bindings.has(next)))
    return Promise.resolve(false);
  runtime.bindings.delete(previous);
  binding.key = next;
  for (const id of runtime.issuedByKey.get(next) ?? [])
    binding.page.issued.add(id);
  runtime.issuedByKey.set(next, binding.page.issued);
  runtime.bindings.set(next, binding);
  return Promise.resolve(true);
}

export async function focusBinding(
  runtime: CompanionState,
  _source: JobSource,
  key: string,
) {
  if (!runtime.bindings.has(key)) return false;
  const binding = requireBinding(runtime, key);
  await runtime.transport.focusTab(binding.browserId, binding.page.active.id);
  return true;
}

export function readPageState(
  runtime: CompanionState,
  _source: JobSource,
  key: string,
) {
  return Promise.resolve(
    runtime.bindings.has(key)
      ? { resultId: key, state: "open" as const, reason: null }
      : {
          resultId: key,
          state: "needs_preparing" as const,
          reason: "no_snapshot" as const,
        },
  );
}

export async function createBinding(
  runtime: CompanionState,
  key: string,
  browserId: string,
  url: string,
  controller: AbortController,
  signal: AbortSignal,
): Promise<Binding> {
  let binding: Binding | undefined;
  const creating = runtime.transport.createTab({
    browserId,
    url,
    keepOpen: true,
  });
  const { tabId } = await whileActive(signal, () => creating).catch((error) => {
    void creating
      .then(({ tabId }) => runtime.transport.closeTab(browserId, tabId))
      .catch(() => undefined);
    throw error;
  });
  const onDetach = (event: CompanionTabDetachedEvent) => {
    const current = binding;
    // Forget the closed page before any abort listener can report a popup return.
    binding = undefined;
    controller.abort(event);
    if (current && runtime.bindings.get(current.key) === current) {
      runtime.bindings.delete(current.key);
      current.unsubscribe();
      current.personSends?.off();
      void current.page.dispose(false).catch(() => undefined);
    }
  };
  const issued = runtime.issuedByKey.get(key) ?? new Set<string>();
  runtime.issuedByKey.set(key, issued);
  const timeouts: ApplyExecutionResult["checkpoints"] = [];
  const page = await createCompanionCdpPage({
    issued,
    onCommandTimeout(detail) {
      timeouts.push({
        id: `companion_timeout_${tabId}_${timeouts.length}`,
        at: new Date().toISOString(),
        state: "failed",
        label: "Browser command timed out",
        detail,
        visualEvidence: [],
      });
    },
    transport: runtime.transport,
    browserId,
    tabId,
    signal,
    onDetach,
    onReturnToOpener() {
      if (binding?.waitingStatus)
        void showPageStatus(runtime, binding, binding.waitingStatus).catch(
          () => undefined,
        );
      if (binding?.person && !binding.working)
        void holdForPerson(runtime, binding).catch(() => undefined);
    },
  });
  binding = {
    page,
    browserId,
    key,
    controller,
    person: false,
    timeouts,
    working: false,
    unsubscribe: () => undefined,
  };
  runtime.bindings.set(key, binding);
  return binding;
}
