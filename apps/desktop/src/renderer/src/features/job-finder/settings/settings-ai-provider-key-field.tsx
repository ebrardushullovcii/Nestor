import type {
  getAiProviderPreset,
  AiProviderControlState,
  AiProviderPresetId,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";

import type {
  AiProviderFormActions,
  AiProviderFormValues,
} from "./settings-ai-provider-form-types";
export function keyStatusLabel(
  state: AiProviderControlState,
  providerId: AiProviderPresetId,
  model: string,
) {
  const entry = state.keys.find((item) => item.providerId === providerId);
  if (!entry || entry.source === "none") {
    if (
      providerId === "opencode_go" &&
      state.effective.source === "default" &&
      state.effective.hasApiKey &&
      model.trim().endsWith("-free")
    ) {
      return {
        text: "Optional for bundled route",
        tone: "neutral" as const,
        hasSavedKey: false,
      };
    }
    return {
      text: "No API key configured",
      tone: "warning" as const,
      hasSavedKey: false,
    };
  }
  if (entry.source === "keychain") {
    return {
      text: `Saved in OS keychain (${entry.maskedKey ?? "••••"})`,
      tone: "positive" as const,
      hasSavedKey: true,
    };
  }
  return {
    // Desktop wording: the key comes from the app's environment, not from a
    // file a person is expected to know about. Neutral, not the info blue.
    text: `Using an environment key (${entry.maskedKey ?? "configured"})`,
    tone: "neutral" as const,
    hasSavedKey: false,
  };
}

export function AiProviderKeyField({
  values,
  actions,
  activePreset,
  activeKeyInfo,
}: {
  values: Pick<AiProviderFormValues, "state" | "apiKeyInput" | "savingKey">;
  actions: Pick<
    AiProviderFormActions,
    "onApiKeyInputChange" | "onSaveKeyOnly" | "onClearKey"
  >;
  activePreset: ReturnType<typeof getAiProviderPreset>;
  activeKeyInfo: ReturnType<typeof keyStatusLabel>;
}) {
  const { state, apiKeyInput, savingKey } = values;
  const { onApiKeyInputChange, onSaveKeyOnly, onClearKey } = actions;
  return (
    <div className="grid min-w-0 gap-1 sm:col-span-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <label
          className="text-(length:--text-small) font-medium text-foreground"
          htmlFor="settings-ai-api-key"
        >
          API key for {activePreset.label}
        </label>
        {activePreset.billingUrl ? (
          <a
            className="inline-flex min-h-6 items-center text-xs font-medium text-primary underline-offset-2 hover:underline"
            href={activePreset.billingUrl}
            rel="noreferrer"
            target="_blank"
          >
            Get API key / check billing ↗
          </a>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input
          autoComplete="off"
          className="h-10 min-w-0 flex-1"
          id="settings-ai-api-key"
          placeholder={
            activeKeyInfo.hasSavedKey
              ? "Enter a new key to replace the saved one"
              : "Paste API key (stored encrypted in OS keychain)"
          }
          spellCheck={false}
          type="password"
          value={apiKeyInput}
          onChange={(event) => onApiKeyInputChange(event.target.value)}
        />
        <Button
          size="field"
          variant="outline"
          disabled={
            savingKey || !apiKeyInput.trim() || !state.encryptionAvailable
          }
          pending={savingKey}
          onClick={onSaveKeyOnly}
        >
          Save key
        </Button>
        {activeKeyInfo.hasSavedKey ? (
          <Button
            size="field"
            variant="ghost"
            disabled={savingKey}
            onClick={onClearKey}
          >
            Clear saved key
          </Button>
        ) : null}
      </div>
      {!state.encryptionAvailable ? (
        <p className="text-xs text-(--warning-text)">
          OS keychain encryption is unavailable here, so keys cannot be saved
          in-app. Set NESTOR_AI_API_KEY in your environment instead.
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          Keys are encrypted with your OS keychain and never written to the
          local database or logs.
        </p>
      )}
    </div>
  );
}
