import { useState, useRef, useCallback } from "react";
import type { ProfileWorkflow } from "./use-profile-workflow";

export const IMPORT_GUARD =
  "Save this step before importing or refreshing from a resume.";

export function useStoredProfileLeaveState() {
  const [dirty, setDirty] = useState(false);
  const [blockLeave, setBlockLeave] = useState(false);
  return { dirty, setDirty, blockLeave, setBlockLeave };
}

export function useStoredProfileLeaveActions(
  state: ReturnType<typeof useStoredProfileLeaveState>,
  saving: boolean,
  setMessage: ProfileWorkflow["setMessage"],
) {
  const { dirty, setDirty, blockLeave, setBlockLeave } = state;
  const onDirtyChange = useCallback(
    (value: boolean, blockNavigation = false) => {
      setDirty(value);
      setBlockLeave(value && blockNavigation);
    },
    [],
  );
  const onDraftEdited = useCallback(() => {
    setMessage(null);
  }, [setMessage]);
  const leaveSave = useRef<(() => Promise<boolean>) | null>(null);
  const onLeaveSaveChange = useCallback(
    (save: (() => Promise<boolean>) | null) => {
      leaveSave.current = save;
    },
    [],
  );
  const saveBeforeLeaving = useCallback(
    () => leaveSave.current?.() ?? Promise.resolve(false),
    [],
  );
  const leaveDiscard = useRef<(() => void) | null>(null);
  const onLeaveDiscardChange = useCallback((discard: (() => void) | null) => {
    leaveDiscard.current = discard;
  }, []);
  const discardBeforeLeaving = useCallback(() => {
    leaveDiscard.current?.();
  }, []);
  const runAfterPendingEdits = async (runAction: () => Promise<unknown>) => {
    if (blockLeave) {
      setMessage(IMPORT_GUARD);
      return;
    }
    if (dirty || saving) {
      const ok = await saveBeforeLeaving();
      if (!ok) {
        setMessage(IMPORT_GUARD);
        return;
      }
    }
    await runAction();
  };

  return {
    dirty,
    blockLeave,
    onDirtyChange,
    onDraftEdited,
    onLeaveSaveChange,
    saveBeforeLeaving,
    onLeaveDiscardChange,
    discardBeforeLeaving,
    runAfterPendingEdits,
  };
}
