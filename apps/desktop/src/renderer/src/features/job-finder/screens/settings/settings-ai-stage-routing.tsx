import {
  AI_PROVIDER_PRESETS,
  getAiProviderPreset,
  type AiProviderPresetId,
  type AiReasoningEffort,
  type AiRoutingStage,
  type AiStageOverrides,
  type AiStageRouteOverride,
} from "@nestor/contracts";
import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";

const ROUTING_STAGES: readonly {
  id: AiRoutingStage;
  label: string;
  hint: string;
}[] = [
  {
    id: "discovery",
    label: "Discovery & screening",
    hint: "Browser search, page extraction, and title screening.",
  },
  {
    id: "fit",
    label: "Fit scoring",
    hint: "Batch fit judgments on discovered postings.",
  },
  {
    id: "writing",
    label: "Resume writing",
    hint: "Tailoring, editing, claim checks, and resume import.",
  },
  {
    id: "apply",
    label: "Applying",
    hint: "Form filling, uploads, and submission verification.",
  },
  {
    id: "assistant",
    label: "Assistant",
    hint: "Side-chat assistant turns and profile suggestions.",
  },
];

const EFFORT_OPTIONS: readonly { value: AiReasoningEffort; label: string }[] = [
  { value: "none", label: "None" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "XHigh" },
  { value: "max", label: "Max" },
];

function countActiveStageOverrides(overrides: AiStageOverrides): number {
  return ROUTING_STAGES.filter(({ id }) => {
    const entry = overrides[id];
    return Boolean(
      entry?.providerId ||
      entry?.model?.trim() ||
      entry?.reasoningEffort ||
      entry?.apiMode ||
      entry?.baseUrl?.trim(),
    );
  }).length;
}

export function SettingsAiStageRouting(props: {
  defaultProviderId: AiProviderPresetId;
  defaultModel: string;
  overrides: AiStageOverrides;
  onChange: (next: AiStageOverrides) => void;
}) {
  const { defaultProviderId, defaultModel, overrides, onChange } = props;
  const activeCount = countActiveStageOverrides(overrides);
  const [expanded, setExpanded] = useState(activeCount > 0);

  useEffect(() => {
    if (activeCount > 0) setExpanded(true);
  }, [activeCount]);

  const updateStage = (
    stage: AiRoutingStage,
    patch: Partial<AiStageRouteOverride>,
  ) => {
    const current: AiStageRouteOverride = overrides[stage] ?? {
      providerId: null,
      baseUrl: null,
      apiMode: null,
      model: null,
      reasoningEffort: null,
    };
    const nextEntry: AiStageRouteOverride = { ...current, ...patch };
    const isEmpty =
      !nextEntry.providerId &&
      !nextEntry.baseUrl?.trim() &&
      !nextEntry.apiMode &&
      !nextEntry.model?.trim() &&
      !nextEntry.reasoningEffort;
    const next = { ...overrides };
    if (isEmpty) {
      delete next[stage];
    } else {
      next[stage] = nextEntry;
    }
    onChange(next);
  };

  return (
    <details
      className="grid min-w-0 gap-3 border-t border-(--surface-panel-border) pt-4"
      data-testid="settings-ai-stage-routing"
      open={expanded}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 text-(length:--text-body) font-medium text-foreground outline-none focus-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden="true"
          className={`size-4 shrink-0 text-muted-foreground transition-transform ${expanded ? "rotate-90" : ""}`}
        />
        <span>Per-stage model &amp; effort routing (optional)</span>
        <span className="ml-auto text-xs text-muted-foreground">
          {activeCount > 0
            ? `${activeCount} stage override${activeCount === 1 ? "" : "s"} active`
            : "All stages use primary route"}
        </span>
      </summary>

      <div className="mt-3 grid min-w-0 gap-3">
        <p className="max-w-[72ch] text-(length:--text-description) leading-5 text-foreground-soft">
          Keep high-volume discovery and fit on a fast low-cost model while
          optionally routing resume writing or applying to another configured
          provider, model, or effort level.
        </p>

        <div className="grid min-w-0 gap-2.5">
          {ROUTING_STAGES.map((stage) => {
            const entry = overrides[stage.id];
            const stageProvider = entry?.providerId ?? null;
            const resolvedPreset = getAiProviderPreset(
              stageProvider ?? defaultProviderId,
            );
            const hasOverride = Boolean(
              entry?.providerId ||
              entry?.model?.trim() ||
              entry?.reasoningEffort,
            );
            const datalistId = `ai-stage-models-${stage.id}`;

            return (
              <div
                key={stage.id}
                className="grid min-w-0 gap-2 rounded-(--radius-small) border border-(--surface-panel-border) px-3 py-2.5 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)_minmax(0,1fr)_minmax(0,0.7fr)_auto] sm:items-center"
                data-testid={`settings-ai-stage-${stage.id}`}
              >
                <div className="grid min-w-0 gap-0.5">
                  <span className="text-(length:--text-small) font-medium text-foreground">
                    {stage.label}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {stage.hint}
                  </span>
                </div>

                <select
                  aria-label={`${stage.label} provider`}
                  className="h-9 w-full min-w-0 rounded-(--radius-button) border border-(--control-border) bg-transparent px-2 text-(length:--text-small)"
                  value={stageProvider ?? ""}
                  onChange={(event) => {
                    const value = event.target.value as AiProviderPresetId | "";
                    if (!value) {
                      updateStage(stage.id, {
                        providerId: null,
                        apiMode: null,
                        baseUrl: null,
                      });
                      return;
                    }
                    const preset = getAiProviderPreset(value);
                    updateStage(stage.id, {
                      providerId: value,
                      apiMode: preset.defaultApiMode,
                      baseUrl: preset.defaultBaseUrl || null,
                      model: preset.defaultModel || null,
                    });
                  }}
                >
                  <option value="">Use primary</option>
                  {AI_PROVIDER_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.label}
                    </option>
                  ))}
                </select>

                <div className="min-w-0">
                  <Input
                    aria-label={`${stage.label} model`}
                    className="h-9 w-full min-w-0"
                    list={datalistId}
                    placeholder={
                      stageProvider
                        ? resolvedPreset.defaultModel || "Model ID"
                        : `Default (${defaultModel})`
                    }
                    value={entry?.model ?? ""}
                    onChange={(event) => {
                      const nextModel = event.target.value;
                      const matched = resolvedPreset.suggestedModels.find(
                        (item) => item.id === nextModel.trim(),
                      );
                      updateStage(stage.id, {
                        model: nextModel.trim() ? nextModel : null,
                        ...(matched ? { apiMode: matched.apiMode } : {}),
                      });
                    }}
                  />
                  <datalist id={datalistId}>
                    {resolvedPreset.suggestedModels.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </datalist>
                </div>

                <select
                  aria-label={`${stage.label} effort`}
                  className="h-9 w-full min-w-0 rounded-(--radius-button) border border-(--control-border) bg-transparent px-2 text-(length:--text-small)"
                  value={entry?.reasoningEffort ?? ""}
                  onChange={(event) => {
                    const value = event.target.value as AiReasoningEffort | "";
                    updateStage(stage.id, {
                      reasoningEffort: value || null,
                    });
                  }}
                >
                  <option value="">Default</option>
                  {EFFORT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>

                <Button
                  size="default"
                  variant="ghost"
                  disabled={!hasOverride}
                  onClick={() =>
                    updateStage(stage.id, {
                      providerId: null,
                      baseUrl: null,
                      apiMode: null,
                      model: null,
                      reasoningEffort: null,
                    })
                  }
                >
                  Reset
                </Button>
              </div>
            );
          })}
        </div>
      </div>
    </details>
  );
}
