import { useEffect, useState } from "react";

import {
  SPEED_LIMIT_BOUNDS,
  hasCustomSpeedLimits,
  resolveSpeedLimits,
  speedLevelOf,
  type JobFinderSettings,
  type ResolvedSpeedLimits,
  type SpeedCustomLimits,
  type SpeedLevel,
  type UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";

/** Where the one-time tip and the assistant send the person. */

import { speedSaveActions, toDraftStrings } from "./speed-save-actions";
export type SpeedSettingsProps = {
  onUpdateWorkspaceBehavior: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
  settings: JobFinderSettings;
};
type CountFieldKey = keyof SpeedCustomLimits;
function parseCountField(
  key: CountFieldKey,
  raw: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  const bounds = SPEED_LIMIT_BOUNDS[key];
  if (!trimmed || !/^\d+$/u.test(trimmed)) {
    return {
      ok: false,
      error: `Enter a whole number from ${bounds.min} to ${bounds.max}.`,
    };
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < bounds.min || value > bounds.max) {
    return {
      ok: false,
      error: `Choose a number from ${bounds.min} to ${bounds.max}.`,
    };
  }
  return { ok: true, value };
}

export function useSpeedSetting({
  settings,
  onUpdateWorkspaceBehavior,
}: SpeedSettingsProps) {
  const savedLevel = speedLevelOf(settings);
  const savedCustom = hasCustomSpeedLimits(settings);
  const savedResolved = resolveSpeedLimits(settings);

  const [level, setLevel] = useState<SpeedLevel>(savedLevel);
  const [customActive, setCustomActive] = useState<boolean>(savedCustom);
  const [committedLimits, setCommittedLimits] =
    useState<ResolvedSpeedLimits>(savedResolved);
  const [customOpen, setCustomOpen] = useState<boolean>(savedCustom);
  const [draftText, setDraftText] = useState<Record<CountFieldKey, string>>(
    () => toDraftStrings(savedResolved),
  );
  const [savingCustom, setSavingCustom] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setLevel(savedLevel);
    setCustomActive(savedCustom);
    setCommittedLimits(savedResolved);
    setDraftText(toDraftStrings(savedResolved));
    if (savedCustom) setCustomOpen(true);
  }, [
    savedCustom,
    savedLevel,
    savedResolved.searchPages,
    savedResolved.applyAtOnce,
    savedResolved.waitingPages,
  ]);

  const parsedFields = {
    searchPages: parseCountField("searchPages", draftText.searchPages),
    applyAtOnce: parseCountField("applyAtOnce", draftText.applyAtOnce),
    waitingPages: parseCountField("waitingPages", draftText.waitingPages),
  };
  const validDraftCounts =
    parsedFields.searchPages.ok &&
    parsedFields.applyAtOnce.ok &&
    parsedFields.waitingPages.ok
      ? {
          searchPages: parsedFields.searchPages.value,
          applyAtOnce: parsedFields.applyAtOnce.value,
          waitingPages: parsedFields.waitingPages.value,
        }
      : null;
  const allDraftsValid = validDraftCounts !== null;

  const previewLimits: ResolvedSpeedLimits =
    customOpen && validDraftCounts
      ? {
          ...committedLimits,
          ...validDraftCounts,
        }
      : committedLimits;

  const draftDiffersFromCommitted =
    validDraftCounts !== null &&
    (validDraftCounts.searchPages !== committedLimits.searchPages ||
      validDraftCounts.applyAtOnce !== committedLimits.applyAtOnce ||
      validDraftCounts.waitingPages !== committedLimits.waitingPages);

  const actions = speedSaveActions({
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
  });
  return {
    level,
    customActive,
    customOpen,
    setCustomOpen,
    draftText,
    setDraftText,
    savingCustom,
    failed,
    parsedFields,
    allDraftsValid,
    previewLimits,
    draftDiffersFromCommitted,
    ...actions,
  };
}
