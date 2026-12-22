import {
  AI_PAID_SWITCH_OPTIONS,
  AI_PROVIDER_PRESETS,
  getAiProviderPreset,
  type AiApiMode,
  type AiPaidSwitchOption,
  type AiProviderControlState,
  type AiProviderPresetId,
  type AiReasoningEffort,
  type AiStageOverrides,
  type TestAiConnectionResult,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { StatusBadge } from "../../components/status-badge";
import { SettingsAiStageRouting } from "./settings-ai-stage-routing";

export interface AiProviderDraft {
  providerId: AiProviderPresetId;
  baseUrl: string;
  apiMode: AiApiMode;
  model: string;
  reasoningEffort: AiReasoningEffort;
  stageOverrides: AiStageOverrides;
}

const API_MODE_OPTIONS: readonly { value: AiApiMode; label: string }[] = [
  { value: "chat_completions", label: "Chat Completions" },
  { value: "responses", label: "Responses API" },
  { value: "messages", label: "Anthropic Messages" },
];

const EFFORT_OPTIONS: readonly { value: AiReasoningEffort; label: string }[] = [
  { value: "none", label: "None" },
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "XHigh" },
  { value: "max", label: "Max" },
];

function keyStatusLabel(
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

interface SettingsAiProviderFormProps {
  state: AiProviderControlState;
  draft: AiProviderDraft;
  apiKeyInput: string;
  dirty: boolean;
  saving: boolean;
  savingKey: boolean;
  testing: boolean;
  statusMessage: string | null;
  errorMessage: string | null;
  testResult: TestAiConnectionResult | null;
  onProviderChange: (providerId: AiProviderPresetId) => void;
  onQuickSwitchPaid?: (option: AiPaidSwitchOption) => void;
  onDraftChange: (patch: Partial<AiProviderDraft>) => void;
  onApiKeyInputChange: (value: string) => void;
  onSaveKeyOnly: () => void;
  onClearKey: () => void;
  onSaveSettings: () => void;
  onDiscardChanges?: () => void;
  onTestConnection: () => void;
  onResetToEnv: () => void;
}

export function SettingsAiProviderForm({
  state,
  draft,
  apiKeyInput,
  dirty,
  saving,
  savingKey,
  testing,
  statusMessage,
  errorMessage,
  testResult,
  onProviderChange,
  onQuickSwitchPaid,
  onDraftChange,
  onApiKeyInputChange,
  onSaveKeyOnly,
  onClearKey,
  onSaveSettings,
  onDiscardChanges,
  onTestConnection,
  onResetToEnv,
}: SettingsAiProviderFormProps) {
  const activePreset = getAiProviderPreset(draft.providerId);
  const activeKeyInfo = keyStatusLabel(state, draft.providerId, draft.model);
  const hasPendingApiKey = Boolean(apiKeyInput.trim());
  const hasUnsavedChanges = dirty || hasPendingApiKey;
  const saveSettingsDisabledReason =
    hasPendingApiKey && !state.encryptionAvailable
      ? "OS keychain encryption is unavailable here, so API keys cannot be saved in-app."
      : !hasUnsavedChanges
        ? "Make a provider, model, or API key change to enable saving."
        : undefined;
  const normalizedDraftModel = draft.model.trim().toLowerCase();
  const isFreePromoModel =
    normalizedDraftModel.endsWith("-free") ||
    normalizedDraftModel.endsWith(":free");
  const isRetiredRouteError = Boolean(
    testResult &&
      !testResult.ok &&
      (testResult.httpStatus === 404 ||
        /\b404\b|not found|no longer serves|retired|model is unavailable|test another available model/iu.test(testResult.message)),
  );
  const showPaidSwitchCard = Boolean(
    onQuickSwitchPaid && (isRetiredRouteError || isFreePromoModel),
  );

  return (
    <article
      className="grid min-w-0 gap-3 border-t border-(--border) pt-4"
      data-testid="settings-ai-provider-form"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <h4 className="font-semibold text-(--text-headline)">
            Primary provider &amp; model
          </h4>
          <p className="text-(length:--text-description) leading-5 text-foreground-soft">
            {!state.effective.hasApiKey
              ? "Choose a provider and add an API key to turn on AI features."
              : state.effective.source === "in_app"
                ? "Active configuration comes from your in-app settings."
                : state.effective.source === "env"
                  ? "Active configuration currently uses your environment settings."
                  : "Using default OpenCode Go route."}
          </p>
        </div>
        {/* When no API key is configured at all, the section header above
            already displays the calm "API key needed" badge, so omit a second
            amber badge repeating the same message right below it. */}
        {!state.effective.hasApiKey &&
        activeKeyInfo.tone === "warning" ? null : (
          <StatusBadge tone={activeKeyInfo.tone}>
            {activeKeyInfo.text}
          </StatusBadge>
        )}
      </div>

      {showPaidSwitchCard && onQuickSwitchPaid ? (
        <div
          className={
            isRetiredRouteError
              ? "grid min-w-0 gap-2 rounded-(--radius-small) border border-(--warning-text)/40 bg-(--surface-well) px-3 py-3"
              : "grid min-w-0 gap-2 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-3"
          }
          data-testid="settings-ai-paid-switch-banner"
        >
          <div className="grid min-w-0 gap-0.5">
            <strong
              className={
                isRetiredRouteError
                  ? "text-sm font-semibold text-(--warning-text)"
                  : "text-sm font-semibold text-foreground"
              }
            >
              {isRetiredRouteError
                ? `Model or route unavailable${testResult?.httpStatus ? ` (HTTP ${testResult.httpStatus})` : ""}`
                : "Other models and providers"}
            </strong>
            <p className="text-xs leading-5 text-foreground-soft">
              {isRetiredRouteError
                ? "Test another model with your provider or choose a different provider below. Switching keeps your saved keys, reasoning effort and per-stage settings."
                : "Free offers can end. Each option uses the account and pricing of the provider shown. Switching keeps your saved keys and per-stage settings."}
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap gap-2">
            {AI_PAID_SWITCH_OPTIONS.map((option) => (
              <Button
                key={option.id}
                size="sm"
                title={option.detail}
                variant={isRetiredRouteError ? "primary" : "outline"}
                onClick={() => onQuickSwitchPaid(option)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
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
              OS keychain encryption is unavailable here, so keys cannot be
              saved in-app. Set NESTOR_AI_API_KEY in your environment instead.
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              Keys are encrypted with your OS keychain and never written to
              the local database or logs.
            </p>
          )}
        </div>
      </div>

      <SettingsAiStageRouting
        defaultModel={draft.model || activePreset.defaultModel}
        defaultProviderId={draft.providerId}
        overrides={draft.stageOverrides}
        onChange={(stageOverrides) => onDraftChange({ stageOverrides })}
      />

      <div
        className="flex min-w-0 flex-wrap items-center gap-2 border-t border-(--border) pt-3"
      >
        <Button
          size="sm"
          disabled={
            saving ||
            !hasUnsavedChanges ||
            (hasPendingApiKey && !state.encryptionAvailable)
          }
          pending={saving}
          title={saveSettingsDisabledReason}
          onClick={onSaveSettings}
        >
          Save AI settings
        </Button>
        {hasUnsavedChanges && onDiscardChanges ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={saving || savingKey}
            onClick={onDiscardChanges}
          >
            Discard changes
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={testing}
          pending={testing}
          onClick={onTestConnection}
        >
          Test connection
        </Button>
        {state.settings.configuredInApp ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={saving}
            onClick={onResetToEnv}
          >
            Use default settings
          </Button>
        ) : null}
        {hasUnsavedChanges && !saving ? (
          <span
            className="text-xs text-foreground-soft"
            data-testid="settings-ai-provider-unsaved"
          >
            {hasPendingApiKey && !dirty
              ? "API key not saved yet — click Save key or Save AI settings."
              : "Unsaved changes — click Save AI settings to apply."}
          </span>
        ) : null}
      </div>

      {testResult ? (
        <p
          role="status"
          data-testid="settings-ai-connection-result"
          className={
            testResult.ok
              ? "text-sm text-(--success-text)"
              : "text-sm text-(--warning-text)"
          }
        >
          {testResult.message}
        </p>
      ) : null}
      {statusMessage ? (
        <p role="status" className="text-sm text-(--success-text)">
          {statusMessage}
        </p>
      ) : null}
      {errorMessage ? (
        <p role="alert" className="text-sm text-(--warning-text)">
          {errorMessage}
        </p>
      ) : null}
    </article>
  );
}
