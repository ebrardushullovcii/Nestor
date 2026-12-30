import { Check, Sparkles, Zap } from "lucide-react";

import { cn } from "@renderer/lib/cn";

import { WORKFLOW_PRESETS } from "./workflow-presets";

import type { WorkflowPresetPickerProps } from "./workflow-preset-picker-props";
import { useWorkflowPreset } from "./use-workflow-preset";

/**
 * 1-click Dual-Persona starting setups for Onboarding and Settings > Applying.
 * Populates ordinary editable Settings only — zero rigid mode locks and zero
 * withheld tools (ADR 0079).
 */

export function WorkflowPresetPicker(props: WorkflowPresetPickerProps) {
  const { surface } = props;
  const {
    effectiveSettings,
    dailyRun,
    activePreset,
    savingId,
    currentApproach,
    feedback,
    applyPreset,
  } = useWorkflowPreset(props);
  return (
    <section
      aria-labelledby={`workflow-presets-heading-${surface}`}
      className={cn(
        surface === "onboarding"
          ? "grid gap-3 rounded-(--radius-field) border border-(--surface-panel-border) bg-background/45 p-4"
          : "grid gap-3 border-b border-(--border) pb-4",
        props.className,
      )}
      data-workflow-presets={surface}
    >
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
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

      <div className="grid gap-2.5 sm:grid-cols-2">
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
