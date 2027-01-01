import { useCallback, useEffect, useRef } from "react";
import type { ProfileSetupStep } from "@nestor/contracts";
import type { ProfileSetupScreenProps } from "../profile-setup-props";
import type { useProfileSetupScreenActions } from "../profile-setup-screen-actions";

export function useSetupLeaveSave({
  currentStep,
  handleSaveStep,
  onLeaveSaveChange,
  setValidationMessage,
}: {
  currentStep: ProfileSetupStep;
  handleSaveStep: ReturnType<
    typeof useProfileSetupScreenActions
  >["handleSaveStep"];
  onLeaveSaveChange: ProfileSetupScreenProps["onLeaveSaveChange"];
  setValidationMessage: (message: string | null) => void;
}) {
  // A complete address typed into Job targets' add-source form counts as a
  // source the person meant to add; every save from the footer adds it first
  // instead of dropping it.
  const pendingSourceFlushRef = useRef<(() => Promise<void>) | null>(null);
  const registerPendingSourceFlush = useCallback(
    (flush: (() => Promise<void>) | null) => {
      pendingSourceFlushRef.current = flush;
    },
    [],
  );
  const flushPendingSource = async () => {
    try {
      await pendingSourceFlushRef.current?.();
      return true;
    } catch (reason) {
      setValidationMessage(
        reason instanceof Error ? reason.message : "Could not save sources.",
      );
      return false;
    }
  };
  // The leave dialog's Save: this step's footer save, without moving on.
  const saveBeforeLeaving = async (): Promise<boolean> =>
    (await flushPendingSource()) &&
    handleSaveStep(currentStep, {
      stayOnCurrentStep: true,
      leaving: true,
    });
  const leaveSave = useRef(saveBeforeLeaving);
  leaveSave.current = saveBeforeLeaving;
  useEffect(() => {
    if (!onLeaveSaveChange) return;
    onLeaveSaveChange(() => leaveSave.current());
    return () => onLeaveSaveChange(null);
  }, [onLeaveSaveChange]);

  function afterSavingPendingSite(action: () => void) {
    void flushPendingSource().then((ok) => {
      if (ok) action();
    });
  }

  return { afterSavingPendingSite, registerPendingSourceFlush };
}
