import {
  AI_PROVIDER_PRESETS,
  type getAiProviderPreset,
  type AiApiMode,
  type AiProviderPresetId,
  type AiReasoningEffort,
} from "@nestor/contracts";

import { Input } from "@renderer/components/ui/input";

import type { AiProviderDraft } from "./ai-provider-draft";
import type { AiProviderFormActions } from "./settings-ai-provider-form-types";
const API_MODE_OPTIONS: readonly { value: AiApiMode; label: string }[] = [
  { value: "chat_completions", label: "Chat Completions" },
  { value: "responses", label: "Responses API" },
  { value: "messages", label: "Anthropic Messages" },
];

export const EFFORT_OPTIONS: readonly {
  value: AiReasoningEffort;
  label: string;
}[] = [
  { value: "none", label: "None" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "XHigh" },
  { value: "max", label: "Max" },
];

export function AiProviderFields({
  draft,
  activePreset,
  actions,
}: {
  draft: AiProviderDraft;
  activePreset: ReturnType<typeof getAiProviderPreset>;
  actions: Pick<AiProviderFormActions, "onDraftChange" | "onProviderChange">;
}) {
  const { onDraftChange, onProviderChange } = actions;
  return (
    <>
      <label className="grid min-w-0 gap-1">
        <span className="text-(length:--text-small) font-medium text-foreground">
          Provider
        </span>
        <select
          aria-label="AI provider"
          className="h-10 w-full min-w-0 rounded-(--radius-button) border border-(--control-border) bg-transparent px-2.5 text-(length:--text-small)"
          value={draft.providerId}
          onChange={(event) =>
            onProviderChange(event.target.value as AiProviderPresetId)
          }
        >
          {AI_PROVIDER_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
        </select>
      </label>

      <label className="grid min-w-0 gap-1">
        <span className="text-(length:--text-small) font-medium text-foreground">
          Model
        </span>
        <Input
          aria-label="AI model"
          className="h-10 w-full min-w-0"
          list="ai-primary-model-suggestions"
          placeholder={activePreset.defaultModel || "Enter model ID"}
          value={draft.model}
          onChange={(event) => {
            const nextModel = event.target.value;
            const matched = activePreset.suggestedModels.find(
              (item) => item.id === nextModel.trim(),
            );
            onDraftChange({
              model: nextModel,
              ...(matched ? { apiMode: matched.apiMode } : {}),
            });
          }}
        />
        <datalist id="ai-primary-model-suggestions">
          {activePreset.suggestedModels.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </datalist>
      </label>

      <label className="grid min-w-0 gap-1">
        <span className="text-(length:--text-small) font-medium text-foreground">
          API protocol
        </span>
        <select
          aria-label="API protocol"
          className="h-10 w-full min-w-0 rounded-(--radius-button) border border-(--control-border) bg-transparent px-2.5 text-(length:--text-small)"
          value={draft.apiMode}
          onChange={(event) =>
            onDraftChange({ apiMode: event.target.value as AiApiMode })
          }
        >
          {API_MODE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      <label className="grid min-w-0 gap-1">
        <span className="text-(length:--text-small) font-medium text-foreground">
          Default reasoning effort
        </span>
        <select
          aria-label="Default reasoning effort"
          className="h-10 w-full min-w-0 rounded-(--radius-button) border border-(--control-border) bg-transparent px-2.5 text-(length:--text-small)"
          value={draft.reasoningEffort}
          onChange={(event) =>
            onDraftChange({
              reasoningEffort: event.target.value as AiReasoningEffort,
            })
          }
        >
          {EFFORT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      <label className="grid min-w-0 gap-1 sm:col-span-2">
        <span className="text-(length:--text-small) font-medium text-foreground">
          Endpoint base URL
        </span>
        <Input
          aria-label="Endpoint base URL"
          className="h-10 w-full min-w-0"
          placeholder="https://opencode.ai/zen/go/v1"
          value={draft.baseUrl}
          onChange={(event) => onDraftChange({ baseUrl: event.target.value })}
        />
      </label>

      {activePreset.pricingNote ? (
        <p className="text-xs text-muted-foreground sm:col-span-2">
          {activePreset.pricingNote}
        </p>
      ) : null}
    </>
  );
}
