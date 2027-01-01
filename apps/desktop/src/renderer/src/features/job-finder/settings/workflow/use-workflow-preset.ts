import type { DailyRunState, JobFinderSettings } from "@nestor/contracts";

import { useCallback, useEffect, useRef, useState } from "react";

import { describeFailure } from "../../shared/notices/describe-failure";
import {
  WORKFLOW_PRESETS,
  detectActiveWorkflowPreset,
  resolveCurrentResumeApproach,
  resolveWorkflowPresetPatch,
  type WorkflowPresetId,
} from "./workflow-presets";

import type { WorkflowPresetPickerProps } from "./workflow-preset-picker-props";
import { persistWorkflowPresetSettings } from "./persist-workflow-preset-settings";
type SaveFeedback = {
  status: "idle" | "saving" | "saved" | "failed";
  message: string | null;
};

function profileTailoringMode(goals: unknown) {
  return goals &&
    typeof goals === "object" &&
    "tailoringMode" in goals &&
    (goals.tailoringMode === "conservative" ||
      goals.tailoringMode === "balanced" ||
      goals.tailoringMode === "aggressive")
    ? goals.tailoringMode
    : null;
}

export function useWorkflowPreset(props: WorkflowPresetPickerProps) {
  const { surface } = props;
  const [loadedSettings, setLoadedSettings] =
    useState<JobFinderSettings | null>(props.settings ?? null);
  const [dailyRun, setDailyRun] = useState<DailyRunState | null>(null);
  const [tailoringMode, setTailoringMode] = useState<
    "conservative" | "balanced" | "aggressive" | null
  >(null);
  const [savingId, setSavingId] = useState<WorkflowPresetId | null>(null);
  const [feedback, setFeedback] = useState<SaveFeedback>({
    status: "idle",
    message: null,
  });

  const hasSettingsProp = props.settings !== undefined;
  const effectiveSettings = hasSettingsProp ? props.settings! : loadedSettings;
  const currentApproach = resolveCurrentResumeApproach(
    effectiveSettings,
    tailoringMode,
  );
  const mountedRef = useRef(true);

  const refreshAuxiliaryState = useCallback(async () => {
    const nestor = window.nestor as Partial<typeof window.nestor> | undefined;
    if (!hasSettingsProp && nestor?.jobs?.run) {
      try {
        const nextSettings = await nestor.jobs.run("get_settings", {});
        if (
          mountedRef.current &&
          nextSettings &&
          typeof nextSettings === "object"
        ) {
          setLoadedSettings(nextSettings);
        }
      } catch {
        // Ignore in minimal test harnesses without full settings bridge.
      }
    }
    if (nestor?.jobs?.run) {
      try {
        const goals = await nestor.jobs.run("get_profile_goals", {});
        const nextTailoringMode = profileTailoringMode(goals);
        if (mountedRef.current) {
          setTailoringMode(nextTailoringMode);
        }
      } catch {
        // Ignore when goals bridge is unavailable.
      }
    }
    if (nestor?.dailyRun?.getState) {
      try {
        const nextDaily = await nestor.dailyRun.getState();
        if (mountedRef.current) setDailyRun(nextDaily);
      } catch {
        // Ignore when dailyRun bridge is unavailable.
      }
    }
  }, [hasSettingsProp]);

  useEffect(() => {
    mountedRef.current = true;
    const nestor = window.nestor as Partial<typeof window.nestor> | undefined;
    void refreshAuxiliaryState();
    const offJobs = nestor?.jobs?.onChange?.((change) => {
      if (change.cause === "settings" || change.cause === "profile") {
        void refreshAuxiliaryState();
      }
    });
    const offDaily = nestor?.dailyRun?.onChange?.((next) => {
      if (mountedRef.current) setDailyRun(next);
    });
    return () => {
      mountedRef.current = false;
      offJobs?.();
      offDaily?.();
    };
  }, [refreshAuxiliaryState]);

  const activePreset = detectActiveWorkflowPreset({
    settings: effectiveSettings,
    dailyRun,
    currentResumeApproach: currentApproach,
  });

  const applyPreset = async (presetId: WorkflowPresetId) => {
    if (savingId !== null) return;
    setSavingId(presetId);
    setFeedback({ status: "saving", message: null });

    const nestor = window.nestor as Partial<typeof window.nestor> | undefined;
    const patch = resolveWorkflowPresetPatch(presetId, {
      surface,
      currentResumeApproach: currentApproach,
    });

    try {
      await persistWorkflowPresetSettings({
        props,
        nestor,
        patch,
        setLoadedSettings,
      });
      if (patch.resumeApproach && patch.resumeApproach !== "original_resume") {
        setTailoringMode(patch.resumeApproach);
      }

      // 4. Daily run schedule & fit defaults (never imposes an implicit send cap)
      if (nestor?.dailyRun?.update) {
        const updatedDaily = await nestor.dailyRun.update(patch.dailyRun);
        setDailyRun(updatedDaily);
      }

      const label =
        WORKFLOW_PRESETS.find((preset) => preset.id === presetId)?.title ??
        "preset";
      setFeedback({
        status: "saved",
        message: `Applied “${label}”. Every setting stays freely editable.`,
      });
    } catch (error) {
      setFeedback({
        status: "failed",
        message: describeFailure(error, {
          unknownSentence: "Could not apply that preset. Try again.",
        }).userMessage,
      });
    } finally {
      setSavingId(null);
    }
  };
  return {
    effectiveSettings,
    dailyRun,
    activePreset,
    savingId,
    currentApproach,
    feedback,
    applyPreset,
  };
}
