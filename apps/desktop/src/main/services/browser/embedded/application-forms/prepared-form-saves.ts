import type { BrowserState } from "../embedded-browser-state";
import {
  isTabHeldByPerson,
  isApplicationPageHeldByPerson,
  ownerHasSendEvidence,
  getApplicationTabIds,
} from "../tab-management/tab-facts";
import { readTab } from "../tab-management/read-tab";

export function setApplicationTabsClosedHandler(
  state: BrowserState,
  handler: (owner: string | null) => void,
): void {
  state.applicationTabsClosed = handler;
}

export function setPreparedFormReclaimer(
  state: BrowserState,
  reclaim: (owner: string, canDiscard: () => boolean) => Promise<boolean>,
): void {
  state.reclaimPreparedForm = reclaim;
}

export function setPreparedFormPersister(
  state: BrowserState,
  persist: (owner: string) => Promise<void>,
): void {
  state.persistPreparedForm = persist;
}

export async function captureNativePreparedForm<T>(
  state: BrowserState,
  owner: string,
  script: string,
): Promise<
  | { status: "captured"; value: T }
  | { status: "unsupported" }
  | { status: "unavailable" }
> {
  if (ownerHasSendEvidence(state, owner)) return { status: "unavailable" };
  const tabs = getApplicationTabIds(state, owner);
  if (tabs.length !== 1) return { status: "unavailable" };
  const tabId = tabs[0]!;
  if (!isTabHeldByPerson(state, tabId)) return { status: "unavailable" };
  const page = state.pageMap.get(tabId);
  if (!page || page.contents.isDestroyed() || page.contents.isLoading())
    return { status: "unavailable" };
  if (page.contents.mainFrame.framesInSubtree.length !== 1)
    return { status: "unsupported" };
  const read = await readTab<T | null>(state, tabId, script).catch(() => null);
  if (!read) return { status: "unavailable" };
  if (
    ownerHasSendEvidence(state, owner) ||
    !state.ownedTabs.get(owner)?.has(tabId) ||
    !isTabHeldByPerson(state, tabId) ||
    page.contents.isDestroyed() ||
    page.contents.isLoading() ||
    page.contents.mainFrame.framesInSubtree.length !== 1
  )
    return { status: "unavailable" };
  if (read.value === null) return { status: "unsupported" };
  return { status: "captured", value: read.value };
}

export function ownersForTab(state: BrowserState, tabId: string): string[] {
  return [...state.ownedTabs.entries()]
    .filter(([, tabs]) => tabs.has(tabId))
    .map(([owner]) => owner);
}

export function clearPreparedFormSyncTimer(
  state: BrowserState,
  owner: string,
): void {
  const timer = state.preparedFormSyncTimers.get(owner);
  if (timer) clearTimeout(timer);
  state.preparedFormSyncTimers.delete(owner);
}

export function triggerPreparedFormSync(
  state: BrowserState,
  owner: string,
): Promise<void> {
  clearPreparedFormSyncTimer(state, owner);
  const persist = state.persistPreparedForm;
  if (!persist) return Promise.resolve();
  const run = Promise.resolve()
    .then(() => persist(owner))
    .catch(() => undefined);
  state.preparedFormSyncPromises.set(owner, run);
  void run.finally(() => {
    if (state.preparedFormSyncPromises.get(owner) === run)
      state.preparedFormSyncPromises.delete(owner);
  });
  return run;
}

export function schedulePreparedFormSyncForTab(
  state: BrowserState,
  tabId: string,
): void {
  if (!state.persistPreparedForm || state.closing) return;
  if (!isTabHeldByPerson(state, tabId)) return;
  for (const owner of ownersForTab(state, tabId)) {
    clearPreparedFormSyncTimer(state, owner);
    const timer = setTimeout(() => {
      state.preparedFormSyncTimers.delete(owner);
      if (state.closing) return;
      if (
        !isApplicationPageHeldByPerson(state, owner) &&
        !ownerHasSendEvidence(state, owner)
      )
        return;
      void triggerPreparedFormSync(state, owner);
    }, 300);
    timer.unref();
    state.preparedFormSyncTimers.set(owner, timer);
  }
}

export async function flushPreparedFormsForTab(
  state: BrowserState,
  tabId: string,
): Promise<void> {
  if (!state.persistPreparedForm) return;
  const owners = ownersForTab(state, tabId).filter(
    (owner) =>
      isApplicationPageHeldByPerson(state, owner) ||
      ownerHasSendEvidence(state, owner),
  );
  if (!owners.length) return;
  await Promise.allSettled(
    owners.map((owner) => triggerPreparedFormSync(state, owner)),
  );
}

export async function flushAllPersonHeldPreparedForms(
  state: BrowserState,
): Promise<void> {
  for (const timer of state.preparedFormSyncTimers.values())
    clearTimeout(timer);
  state.preparedFormSyncTimers.clear();
  const owners = state.persistPreparedForm
    ? [...state.ownedTabs.keys()].filter(
        (owner) =>
          isApplicationPageHeldByPerson(state, owner) ||
          ownerHasSendEvidence(state, owner),
      )
    : [];
  const pending = [
    ...new Set([...owners, ...state.preparedFormSyncPromises.keys()]),
  ];
  if (!pending.length) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.allSettled(
        pending.map((owner) =>
          owners.includes(owner)
            ? triggerPreparedFormSync(state, owner)
            : (state.preparedFormSyncPromises.get(owner) ?? Promise.resolve()),
        ),
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 3_000);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
