import type {
  DailyRunState,
  JobFinderSettings,
  UpdateAiBehaviorInput,
  UpdateApplicationDefaultsInput,
  UpdateWorkspaceBehaviorInput,
} from "@nestor/contracts";
import { Check, Sparkles, Zap } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { cn } from "@renderer/lib/cn";
import { describeFailure } from "../../lib/describe-failure";
import { SETTINGS_MEASURE_CLASS } from "./settings-row";
import {
  WORKFLOW_PRESETS,
  detectActiveWorkflowPreset,
  resolveCurrentResumeApproach,
  resolveWorkflowPresetPatch,
  type WorkflowPresetId,
  type WorkflowPresetSurface,
} from "./workflow-presets";

type SaveFeedback = {
  status: "idle" | "saving" | "saved" | "failed";
  message: string | null;
};

/**
 * 1-click Dual-Persona starting setups for Onboarding and Settings > Applying.
 * Populates ordinary editable Settings only — zero rigid mode locks and zero
 * withheld tools (ADR 0079).
 */
export function WorkflowPresetPicker(props: {
  surface: WorkflowPresetSurface;
  settings?: JobFinderSettings | null;
  onUpdateApplicationDefaults?: (
    input: UpdateApplicationDefaultsInput,
  ) => Promise<boolean | void> | void;
  onUpdateAiBehavior?: (
    input: UpdateAiBehaviorInput,
  ) => Promise<boolean | void> | void;
  onUpdateWorkspaceBehavior?: (
    input: UpdateWorkspaceBehaviorInput,
  ) => Promise<boolean | void> | void;
  className?: string;
}) {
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
        if (mountedRef.current && nextSettings && typeof nextSettings === "object") {
          setLoadedSettings(nextSettings);
        }
      } catch {
        // Ignore in minimal test harnesses without full settings bridge.
      }
    }
    if (nestor?.jobs?.run) {
      try {
        const goals = await nestor.jobs.run("get_profile_goals", {});
        const nextTailoringMode =
          goals &&
          typeof goals === "object" &&
          "tailoringMode" in goals &&
          (goals.tailoringMode === "conservative" ||
            goals.tailoringMode === "balanced" ||
            goals.tailoringMode === "aggressive")
            ? goals.tailoringMode
            : null;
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
      // 1. Application automation mode (Send for me / Fill in for me)
      if (props.onUpdateApplicationDefaults) {
        const saved = await props.onUpdateApplicationDefaults(
          patch.applicationDefaults,
        );
        if (saved === false) {
          throw new Error("Could not save application mode.");
        }
      } else if (nestor?.jobs?.run) {
        const updated = await nestor.jobs.run("patch_settings", {
          fields: {
            applicationAutomationMode:
              patch.applicationDefaults.applicationAutomationMode,
          },
        });
        if (updated && typeof updated === "object") {
          setLoadedSettings(updated);
        }
      }

      // 2. Write resumes on shortlist (only when the preset sets it, e.g. Curated high-craft)
      if (patch.workspaceBehavior) {
        if (props.onUpdateWorkspaceBehavior) {
          const saved = await props.onUpdateWorkspaceBehavior(
            patch.workspaceBehavior,
          );
          if (saved === false) {
            throw new Error("Could not save resume shortlist setting.");
          }
        } else if (nestor?.jobs?.run) {
          const updated = await nestor.jobs.run("patch_settings", {
            fields: {
              writeResumesOnShortlist:
                patch.workspaceBehavior.writeResumesOnShortlist,
            },
          });
          if (updated && typeof updated === "object") {
            setLoadedSettings(updated);
          }
        }
      }

      // 3. Search selectivity + resume tailoring level (preserving Settings choice when asked)
      if (props.onUpdateAiBehavior) {
        const saved = await props.onUpdateAiBehavior(patch.aiBehavior);
        if (saved === false) {
          throw new Error("Could not save search selectivity or resume level.");
        }
      } else if (nestor?.jobs?.run) {
        if (patch.resumeApproach) {
          const approachResult = await nestor.jobs.run("set_resume_approach", {
            approach: patch.resumeApproach,
          });
          if (approachResult?.settings) {
            setLoadedSettings(approachResult.settings);
          }
        }
        const selectivity = patch.aiBehavior.aiBehavior?.jobSearch?.selectivity;
        if (selectivity) {
          const updated = await nestor.jobs.run("patch_settings", {
            fields: {
              "aiBehavior.jobSearch.selectivity": selectivity,
            },
          });
          if (updated && typeof updated === "object") {
            setLoadedSettings(updated);
          }
        }
      }

      if (
        patch.resumeApproach &&
        patch.resumeApproach !== "original_resume"
      ) {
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

  return (
    <section
      aria-labelledby={`workflow-presets-heading-${surface}`}
      className={cn(
        surface === "onboarding"
          ? "grid gap-3 rounded-(--radius-field) border border-(--surface-panel-border) bg-background/45 p-4"
          : cn(
              "grid gap-3 border-b border-(--surface-panel-border) pb-4",
              SETTINGS_MEASURE_CLASS,
            ),
        props.className,
      )}
      data-workflow-presets={surface}
    >
      <div className="grid gap-1">
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-2",
            surface === "settings" && SETTINGS_MEASURE_CLASS,
          )}
        >
          <h4
            className="text-sm font-semibold text-foreground"
            id={`workflow-presets-heading-${surface}`}
          >
            Starting setups
          </h4>
          {activePreset === null && effectiveSettings && dailyRun ? (
            <span className="text-xs text-foreground-muted">
              Using custom settings
            </span>
          ) : null}
        </div>
        <p className="max-w-[70ch] text-(length:--text-small) leading-5 text-foreground-soft">
          Pick a 1-click starting setup to fill in your applying, Daily run, and
          tailoring settings. You can change any setting individually anytime.
        </p>
      </div>

      <div
        className={cn(
          "grid gap-2.5 sm:grid-cols-2",
          surface === "settings" ? SETTINGS_MEASURE_CLASS : "",
        )}
      >
        {WORKFLOW_PRESETS.map((preset) => {
          const isActive = activePreset === preset.id;
          const isBusy = savingId === preset.id;
          const Icon = preset.id === "apply_at_scale" ? Zap : Sparkles;
          return (
            <button
              aria-pressed={isActive}
              className={cn(
                "group flex min-w-0 flex-col gap-2 rounded-(--radius-field) border px-3.5 py-3 text-left transition-[border-color,background-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) focus-ring disabled:cursor-not-allowed disabled:opacity-60",
                isActive
                  ? "border-primary bg-primary/10 ring-1 ring-primary"
                  : "border-(--control-border) bg-card/50 hover:border-(--control-border-hover) hover:bg-accent/50",
              )}
              data-workflow-preset={preset.id}
              data-workflow-preset-active={isActive ? "true" : undefined}
              disabled={savingId !== null}
              key={preset.id}
              onClick={() => void applyPreset(preset.id)}
              type="button"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Icon
                    aria-hidden="true"
                    className={cn(
                      "size-4 shrink-0",
                      isActive ? "text-primary" : "text-foreground-soft",
                    )}
                  />
                  <span className="text-(length:--text-body) font-semibold text-foreground">
                    {preset.title}
                  </span>
                </div>
                {isActive ? (
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/30 bg-card px-2 py-0.5 text-xs font-medium text-primary">
                    <Check aria-hidden="true" className="size-3" />
                    Active
                  </span>
                ) : isBusy ? (
                  <span className="shrink-0 text-xs text-foreground-muted">
                    Applying…
                  </span>
                ) : null}
              </div>
              <p className="text-xs leading-5 text-foreground-soft">
                {preset.id === "apply_at_scale" &&
                surface === "settings" &&
                currentApproach === "aggressive"
                  ? "Search daily, tailor resumes, and send strong and good matches. Aggressive drafts still need your approval before sending."
                  : preset.description}
              </p>
              <div className="mt-auto flex flex-wrap gap-1 pt-0.5">
                {preset.highlights(surface).map((item) => (
                  <span
                    className="rounded-full border border-(--surface-panel-border) bg-background/70 px-2 py-0.5 text-xs text-foreground-soft"
                    key={item}
                  >
                    {item}
                  </span>
                ))}
              </div>
            </button>
          );
        })}
      </div>

      {feedback.message ? (
        <p
          className={
            feedback.status === "failed"
              ? "text-xs leading-5 text-destructive"
              : "text-xs leading-5 text-(--success-text)"
          }
          data-workflow-preset-status={feedback.status}
          role={feedback.status === "failed" ? "alert" : "status"}
        >
          {feedback.message}
        </p>
      ) : null}
    </section>
  );
}
