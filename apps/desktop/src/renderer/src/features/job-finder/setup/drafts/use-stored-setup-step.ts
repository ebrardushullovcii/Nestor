import { useEffect, useMemo, useRef, useState } from "react";

import type { CandidateProfile, ProfileSetupStep } from "@nestor/contracts";

import type { useProfileWorkflow } from "../../profile/workspace/use-profile-workflow";

export function useStoredSetupStep(
  profile: CandidateProfile | null,
  workflow: ReturnType<typeof useProfileWorkflow>,
  initialLocationStep: ProfileSetupStep | null,
) {
  const [localStep, setLocalStep] = useState<ProfileSetupStep | null>(
    initialLocationStep,
  );
  const setupState = workflow.state?.profileSetupState;
  const latestImportRun = workflow.state?.latestResumeImportRun ?? null;
  const persistedStepRef = useRef<ProfileSetupStep | undefined>(
    setupState?.currentStep,
  );
  useEffect(() => {
    const nextStep = setupState?.currentStep;
    if (
      persistedStepRef.current !== undefined &&
      nextStep !== undefined &&
      nextStep !== persistedStepRef.current
    ) {
      setLocalStep(null);
    }
    persistedStepRef.current = nextStep;
  }, [setupState?.currentStep]);
  const lastRunRef = useRef<{
    initialized: boolean;
    id: string | null;
    status: string | null;
  }>({
    initialized: workflow.state !== null,
    id: latestImportRun?.id ?? null,
    status: latestImportRun?.status ?? null,
  });
  useEffect(() => {
    if (!workflow.state) return;
    const nextId = latestImportRun?.id ?? null;
    const nextStatus = latestImportRun?.status ?? null;
    const prev = lastRunRef.current;
    // When a replacement import finishes cleanly (even if it lands on the same
    // persisted step as before), release any local stepper view so setup opens
    // on the new post-import step. A failed or canceled upload keeps the user
    // on the current view so the refusal stays visible.
    if (
      prev.initialized &&
      nextId !== null &&
      nextStatus !== null &&
      nextStatus !== "failed" &&
      nextStatus !== "parsing" &&
      (nextId !== prev.id || prev.status === "parsing")
    ) {
      setLocalStep(null);
    }
    lastRunRef.current = { initialized: true, id: nextId, status: nextStatus };
  }, [workflow.state, latestImportRun?.id, latestImportRun?.status]);
  const effectiveSetupState = useMemo(
    () =>
      setupState &&
      localStep &&
      (setupState.status !== "not_started" ||
        profile?.baseResume.extractionStatus === "ready")
        ? { ...setupState, currentStep: localStep }
        : setupState,
    [localStep, profile?.baseResume.extractionStatus, setupState],
  );

  return { setupState, effectiveSetupState, setLocalStep };
}
