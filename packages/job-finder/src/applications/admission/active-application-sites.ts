import type { createApplicationWorkers } from "../queue/application-workers";

export function createActiveApplicationSites({
  activeRunState,
  checkingUncertainSiteKeys,
  wake,
}: {
  activeRunState: ReturnType<typeof createApplicationWorkers>["activeRunState"];
  checkingUncertainSiteKeys: Map<number, string | null>;
  wake: () => void;
}) {
  const occupiedSiteKeys = (): Set<string> => {
    const keys = new Set<string>();
    for (const state of activeRunState.values()) {
      if (state.siteKey) keys.add(state.siteKey);
    }
    for (const key of checkingUncertainSiteKeys.values()) {
      if (key) keys.add(key);
    }
    return keys;
  };
  const updateActiveSiteKey = (
    id: number,
    attempt: number,
    nextSiteKey: string | null,
  ) => {
    const tracker = activeRunState.get(id);
    if (!tracker || tracker.attempt !== attempt) return;
    if (tracker.siteKey === nextSiteKey) return;
    const previousSiteKey = tracker.siteKey;
    tracker.siteKey = nextSiteKey;
    if (previousSiteKey !== null) wake();
  };
  const updateUncertainCheckSiteKey = (
    id: number,
    nextSiteKey: string | null,
  ) => {
    if (!checkingUncertainSiteKeys.has(id)) return;
    const previousSiteKey = checkingUncertainSiteKeys.get(id) ?? null;
    if (previousSiteKey === nextSiteKey) return;
    checkingUncertainSiteKeys.set(id, nextSiteKey);
    if (previousSiteKey !== null) wake();
  };
  return { occupiedSiteKeys, updateActiveSiteKey, updateUncertainCheckSiteKey };
}
