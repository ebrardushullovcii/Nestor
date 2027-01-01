import {
  EMPTY_SPEED_CUSTOM_LIMITS,
  SPEED_LEVELS,
  type ResolvedSpeedLimits,
  type SpeedCustomLimits,
  type SpeedLevel,
  type UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";

/** Where the one-time tip and the assistant send the person. */

type CountFieldKey = keyof SpeedCustomLimits;
export function toDraftStrings(
  limits: Pick<
    ResolvedSpeedLimits,
    "searchPages" | "applyAtOnce" | "waitingPages"
  >,
): Record<CountFieldKey, string> {
  return {
    searchPages: String(limits.searchPages),
    applyAtOnce: String(limits.applyAtOnce),
    waitingPages: String(limits.waitingPages),
  };
}

export function speedSaveActions({
  onUpdateWorkspaceBehavior,
  level,
  customActive,
  committedLimits,
  validDraftCounts,
  setLevel,
  setCustomActive,
  setCommittedLimits,
  setDraftText,
  setSavingCustom,
  setFailed,
}: {
  onUpdateWorkspaceBehavior: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
  level: SpeedLevel;
  customActive: boolean;
  committedLimits: ResolvedSpeedLimits;
  validDraftCounts: {
    searchPages: number;
    applyAtOnce: number;
    waitingPages: number;
  } | null;
  setLevel: (level: SpeedLevel) => void;
  setCustomActive: (active: boolean) => void;
  setCommittedLimits: (limits: ResolvedSpeedLimits) => void;
  setDraftText: (text: Record<CountFieldKey, string>) => void;
  setSavingCustom: (saving: boolean) => void;
  setFailed: (failed: boolean) => void;
}) {
  // A preset acts when picked, like the switches: it saves at once and goes
  // back if the save fails.
  const choosePreset = (next: SpeedLevel) => {
    if (!customActive && next === level) return;
    const previousLevel = level;
    const previousCustom = customActive;
    const previousLimits = committedLimits;
    const nextResolved: ResolvedSpeedLimits = {
      ...SPEED_LEVELS[next],
      level: next,
      custom: false,
    };
    setLevel(next);
    setCustomActive(false);
    setCommittedLimits(nextResolved);
    setDraftText(toDraftStrings(nextResolved));
    setFailed(false);
    const revert = () => {
      setLevel(previousLevel);
      setCustomActive(previousCustom);
      setCommittedLimits(previousLimits);
      setDraftText(toDraftStrings(previousLimits));
      setFailed(true);
    };
    const payload: UpdateWorkspaceBehaviorInput = previousCustom
      ? { speedLevel: next, speedLimits: { ...EMPTY_SPEED_CUSTOM_LIMITS } }
      : { speedLevel: next };
    try {
      void Promise.resolve(onUpdateWorkspaceBehavior(payload)).then((ok) => {
        if (ok === false) revert();
      }, revert);
    } catch {
      revert();
    }
  };

  const applyCustomCounts = () => {
    if (!validDraftCounts) return;
    const base = SPEED_LEVELS[level];
    const {
      searchPages: nextSearch,
      applyAtOnce: nextApply,
      waitingPages: nextWaiting,
    } = validDraftCounts;
    const matchesBase =
      nextSearch === base.searchPages &&
      nextApply === base.applyAtOnce &&
      nextWaiting === base.waitingPages;
    const nextCustomLimits: SpeedCustomLimits = matchesBase
      ? { ...EMPTY_SPEED_CUSTOM_LIMITS }
      : {
          searchPages: nextSearch,
          applyAtOnce: nextApply,
          waitingPages: nextWaiting,
        };
    const previousCustom = customActive;
    const previousLimits = committedLimits;
    const nextResolved: ResolvedSpeedLimits = {
      level,
      custom: !matchesBase,
      label: matchesBase ? base.label : "Custom",
      searchPages: nextSearch,
      applyAtOnce: nextApply,
      waitingPages: nextWaiting,
      fitRequests: base.fitRequests,
    };
    setCustomActive(!matchesBase);
    setCommittedLimits(nextResolved);
    setDraftText(toDraftStrings(nextResolved));
    setSavingCustom(true);
    setFailed(false);
    const revert = () => {
      setCustomActive(previousCustom);
      setCommittedLimits(previousLimits);
      setDraftText(toDraftStrings(previousLimits));
      setFailed(true);
    };
    saveCounts({ speedLimits: nextCustomLimits }, revert);
  };

  const resetToPreset = () => {
    const base = SPEED_LEVELS[level];
    const nextResolved: ResolvedSpeedLimits = {
      ...base,
      level,
      custom: false,
    };
    if (!customActive) {
      setDraftText(toDraftStrings(nextResolved));
      return;
    }
    const previousCustom = customActive;
    const previousLimits = committedLimits;
    setCustomActive(false);
    setCommittedLimits(nextResolved);
    setDraftText(toDraftStrings(nextResolved));
    setSavingCustom(true);
    setFailed(false);
    const revert = () => {
      setCustomActive(previousCustom);
      setCommittedLimits(previousLimits);
      setDraftText(toDraftStrings(previousLimits));
      setFailed(true);
    };
    saveCounts({ speedLimits: { ...EMPTY_SPEED_CUSTOM_LIMITS } }, revert);
  };
  function saveCounts(
    payload: UpdateWorkspaceBehaviorInput,
    revert: () => void,
  ) {
    try {
      void Promise.resolve(onUpdateWorkspaceBehavior(payload))
        .then((ok) => {
          if (ok === false) revert();
        }, revert)
        .finally(() => setSavingCustom(false));
    } catch {
      setSavingCustom(false);
      revert();
    }
  }

  return { choosePreset, applyCustomCounts, resetToPreset };
}
