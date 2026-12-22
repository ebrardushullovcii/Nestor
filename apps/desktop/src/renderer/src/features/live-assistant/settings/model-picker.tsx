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
import { ProviderDialog } from "../answering/provider-dialog";
import { useProviders } from "../answering/use-providers";
import { ChoiceSetting } from "./setting-fields";
import { EFFORT_LEVELS, useModelChoices } from "../answering/model-choices";

/** Providers with a key, plus the one in use. A custom one is set up in Job Finder. */
function useProviderOptions(current: AiProviderPresetId) {
  const { providers } = useProviders();
  const { choices } = useModelChoices(true);
  const usable = new Set([
    current,
    ...(providers ?? []).filter((p) => p.connected).map((p) => p.providerId),
    ...(choices ?? []).map((choice) => choice.providerId),
  ]);
  return AI_PROVIDER_PRESETS.filter(({ id }) => usable.has(id)).map(
    ({ id, label }) => ({ value: id, label }),
  );
}

const modes = [
  { value: "chat_completions", label: "Chat Completions" },
  { value: "responses", label: "Responses" },
  { value: "messages", label: "Messages" },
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

/** The catalog's live models for this provider; the provider's own list until it loads. */
function useProviderModels(preset: ReturnType<typeof getAiProviderPreset>) {
  const { choices } = useModelChoices(true);
  const listed = choices?.filter(
    (item) => item.providerId === preset.id && item.status !== "deprecated",
  );
  return listed?.length
    ? listed.map((item) => ({ id: item.model, label: item.label }))
    : preset.suggestedModels.map(({ id, label }) => ({ id, label }));
}

function ProviderSetting(props: {
  current: AiProviderPresetId;
  onChange: (providerId: AiProviderPresetId) => void;
}) {
  const options = useProviderOptions(props.current);
  const [adding, setAdding] = useState(false);
  return (
    <>
      <ChoiceSetting
        label="Provider"
        hint={
          props.current === "custom"
            ? "Uses the custom provider URL and key saved in Job Finder settings › AI behavior."
            : "Lists providers with a key saved under AI providers above."
        }
        footer={
          <Button
            type="button"
            variant="link"
            size="xs"
            className="justify-self-start px-0"
            onClick={() => setAdding(true)}
          >
            Add a provider
          </Button>
        }
        value={props.current}
        options={options}
        onChange={props.onChange}
      />
      <ProviderDialog open={adding} onClose={() => setAdding(false)} />
    </>
  );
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
  const models = useProviderModels(preset);
  const options = models.map(({ id, label }) => ({
    value: id,
    label,
  }));
  const known = options.some((item) => item.value === model.model);
  if (!known && !draft)
    options.push({ value: model.model, label: model.model });
  return (
    <>
      <ProviderSetting current={current.providerId} onChange={changeProvider} />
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
          // The catalog decides where and in which format the model is called.
          save({ ...current, model: id, apiMode: null, baseUrl: null });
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
          options={EFFORT_LEVELS}
          onChange={(reasoningEffort) => save({ ...model, reasoningEffort })}
        />
      )}
      {draft ? null : children}
    </>
  );
}
