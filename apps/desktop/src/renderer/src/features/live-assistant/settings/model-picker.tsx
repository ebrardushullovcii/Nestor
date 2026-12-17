import {
  AI_PROVIDER_PRESETS,
  getAiProviderPreset,
  type AiProviderPresetId,
  type AiApiMode,
  type LiveModelSettings,
} from "@nestor/contracts";
import { useState, type ReactNode } from "react";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { ChoiceSetting } from "./setting-fields";

const providers = AI_PROVIDER_PRESETS.map(({ id, label }) => ({
  value: id,
  label,
}));
const modes = [
  { value: "chat_completions", label: "Chat Completions" },
  { value: "responses", label: "Responses" },
  { value: "messages", label: "Messages" },
] as const;
const effort = [
  { value: "none", label: "None" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra high" },
  { value: "max", label: "Maximum" },
] as const;
type Props = {
  model: LiveModelSettings;
  save: (value: LiveModelSettings) => void;
};

function ManualModel({ model, save, cancel }: Props & { cancel: () => void }) {
  const [id, setId] = useState(model.model);
  const [mode, setMode] = useState<AiApiMode>(
    model.apiMode ?? getAiProviderPreset(model.providerId).defaultApiMode,
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (id.trim()) save({ ...model, model: id.trim(), apiMode: mode });
      }}
    >
      <label className="grid gap-1 text-sm">
        Model ID
        <Input
          placeholder="Enter the provider’s model ID"
          autoFocus
          maxLength={200}
          value={id}
          onChange={(event) => setId(event.target.value)}
        />
      </label>
      <ChoiceSetting
        label="API mode"
        value={mode}
        options={modes}
        onChange={setMode}
      />
      <div className="flex gap-2 pb-3">
        <Button size="sm" type="submit" disabled={!id.trim()}>
          Save model
        </Button>
        <Button size="sm" type="button" variant="ghost" onClick={cancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function providerDefaults(
  model: LiveModelSettings,
  providerId: AiProviderPresetId,
) {
  const next = getAiProviderPreset(providerId);
  return {
    ...model,
    providerId,
    model: next.defaultModel,
    apiMode: next.defaultApiMode,
    baseUrl: null,
  };
}

function liveModels(preset: ReturnType<typeof getAiProviderPreset>) {
  const models = [...preset.suggestedModels];
  if (preset.id === "opencode_go")
    models.push({
      id: "subq-savant-1.4-free",
      label: "SubQ Savant 1.4 Free",
      apiMode: "chat_completions",
    });
  return models;
}

export function ModelPicker({
  model,
  save,
  children,
}: Props & { children: ReactNode }) {
  const [draft, setDraft] = useState<LiveModelSettings | null>(null);
  const current = draft ?? model;
  const preset = getAiProviderPreset(current.providerId);
  function changeProvider(providerId: AiProviderPresetId) {
    const value = providerDefaults(model, providerId);
    if (!value.model) return setDraft(value);
    setDraft(null);
    save(value);
  }
  const models = liveModels(preset);
  const options = models.map(({ id, label }) => ({
    value: id,
    label,
  }));
  const known = options.some((item) => item.value === model.model);
  if (!known && !draft)
    options.push({ value: model.model, label: model.model });
  return (
    <>
      <ChoiceSetting
        label="Provider"
        hint={
          current.providerId === "custom"
            ? "Uses your custom provider URL and key from Settings → AI."
            : "Uses the key saved in Settings → AI."
        }
        value={current.providerId}
        options={providers}
        onChange={changeProvider}
      />
      <ChoiceSetting
        label="Model"
        value={draft ? "__manual__" : model.model}
        options={[
          ...options,
          { value: "__manual__", label: "Enter a model ID…" },
        ]}
        onChange={(id) => {
          const selected = models.find((item) => item.id === id);
          if (!selected)
            return setDraft({ ...current, model: known ? "" : current.model });
          setDraft(null);
          save({ ...current, model: id, apiMode: selected.apiMode });
        }}
      />
      {draft ? (
        <ManualModel
          key={draft.providerId}
          model={draft}
          cancel={() => setDraft(null)}
          save={(value) => {
            setDraft(null);
            save(value);
          }}
        />
      ) : (
        <ChoiceSetting
          label="Reasoning effort"
          hint={
            model.providerId === "opencode_go" &&
            model.model === "muse-ember-1.1-free"
              ? "OpenCode retired this free model. Choose a current model above to resume answers. Provider charges may apply."
              : "Higher settings can make replies slower. Support varies by model."
          }
          value={model.reasoningEffort}
          options={effort}
          onChange={(reasoningEffort) => save({ ...model, reasoningEffort })}
        />
      )}
      {draft ? null : children}
    </>
  );
}
