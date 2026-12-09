import {
  getAiProviderPreset,
  type AiProviderControlState,
  type AiProviderPresetId,
  type AiUsageSummary,
  type TestAiConnectionResult,
} from "@nestor/contracts";
import { useCallback, useEffect, useState } from "react";
import { StatusBadge } from "../../components/status-badge";
import {
  SettingsAiProviderForm,
  type AiProviderDraft,
} from "./settings-ai-provider-form";
import { SettingsAiSpendSummary } from "./settings-ai-spend-summary";

function seedDraftFromState(state: AiProviderControlState): AiProviderDraft {
  const active = state.settings.configuredInApp
    ? state.settings
    : state.effective;
  return {
    providerId: active.providerId,
    baseUrl:
      active.baseUrl ??
      getAiProviderPreset(active.providerId).defaultBaseUrl ??
      "",
    apiMode: active.apiMode,
    model: active.model,
    reasoningEffort: active.reasoningEffort,
    stageOverrides: state.settings.stageOverrides,
  };
}

export function SettingsAiProviderSection() {
  const aiBridge =
    typeof window !== "undefined" ? window.nestor?.ai : undefined;

  const [state, setState] = useState<AiProviderControlState | null>(null);
  const [draft, setDraft] = useState<AiProviderDraft | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestAiConnectionResult | null>(
    null,
  );

  const [usage, setUsage] = useState<AiUsageSummary | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);

  const loadUsage = useCallback(async () => {
    if (!aiBridge) return;
    setUsageLoading(true);
    setUsageError(null);
    try {
      const summary = await aiBridge.getUsageSummary({ windowDays: 30 });
      setUsage(summary);
    } catch (reason) {
      setUsageError(
        reason instanceof Error ? reason.message : "Could not load AI usage.",
      );
    } finally {
      setUsageLoading(false);
    }
  }, [aiBridge]);

  const loadState = useCallback(async () => {
    if (!aiBridge) return;
    try {
      const next = await aiBridge.getState();
      setState(next);
      setDraft(seedDraftFromState(next));
      setDirty(false);
      setErrorMessage(null);
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error
          ? reason.message
          : "Could not load AI provider settings.",
      );
    }
  }, [aiBridge]);

  useEffect(() => {
    if (!aiBridge) return;
    void loadState();
    void loadUsage();
  }, [aiBridge, loadState, loadUsage]);

  if (!aiBridge) {
    return null;
  }

  const updateDraft = (patch: Partial<AiProviderDraft>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current));
    setDirty(true);
    setStatusMessage(null);
    setTestResult(null);
  };

  const handleProviderChange = (providerId: AiProviderPresetId) => {
    const preset = getAiProviderPreset(providerId);
    updateDraft({
      providerId,
      baseUrl: preset.defaultBaseUrl,
      apiMode: preset.defaultApiMode,
      model: preset.defaultModel,
    });
    setApiKeyInput("");
  };

  const handleSaveSettings = async () => {
    if (!draft) return;
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      if (apiKeyInput.trim()) {
        await aiBridge.saveApiKey({
          providerId: draft.providerId,
          apiKey: apiKeyInput.trim(),
        });
        setApiKeyInput("");
      }
      const next = await aiBridge.updateSettings({
        configuredInApp: true,
        providerId: draft.providerId,
        baseUrl: draft.baseUrl.trim() || null,
        apiMode: draft.apiMode,
        model: draft.model.trim(),
        reasoningEffort: draft.reasoningEffort,
        stageOverrides: draft.stageOverrides,
      });
      setState(next);
      setDraft(seedDraftFromState(next));
      setDirty(false);
      setStatusMessage(
        "AI provider and routing saved. Applies on the next call.",
      );
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error
          ? reason.message
          : "Could not save AI provider settings.",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleResetToEnv = async () => {
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const next = await aiBridge.updateSettings({
        configuredInApp: false,
        stageOverrides: {},
      });
      setState(next);
      setDraft(seedDraftFromState(next));
      setDirty(false);
      setStatusMessage("Reverted to .env.local / built-in defaults.");
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error
          ? reason.message
          : "Could not reset AI settings.",
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveKeyOnly = async () => {
    if (!draft || !apiKeyInput.trim()) return;
    setSavingKey(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const next = await aiBridge.saveApiKey({
        providerId: draft.providerId,
        apiKey: apiKeyInput.trim(),
      });
      setState(next);
      setApiKeyInput("");
      setStatusMessage("API key saved in your OS keychain.");
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error ? reason.message : "Could not save API key.",
      );
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearKey = async () => {
    if (!draft) return;
    setSavingKey(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const next = await aiBridge.clearApiKey({
        providerId: draft.providerId,
      });
      setState(next);
      setStatusMessage("Saved API key removed from OS keychain.");
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error ? reason.message : "Could not clear API key.",
      );
    } finally {
      setSavingKey(false);
    }
  };

  const handleTestConnection = async () => {
    if (!draft) return;
    setTesting(true);
    setErrorMessage(null);
    setTestResult(null);
    try {
      const result = await aiBridge.testConnection({
        providerId: draft.providerId,
        baseUrl: draft.baseUrl.trim() || null,
        apiMode: draft.apiMode,
        model: draft.model.trim() || undefined,
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      });
      setTestResult(result);
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error
          ? reason.message
          : "Connection check could not run.",
      );
    } finally {
      setTesting(false);
    }
  };

  return (
    <section
      className="surface-panel-shell relative grid min-w-0 content-start gap-4 overflow-hidden rounded-(--radius-field) border border-(--surface-panel-border) px-4 py-4"
      data-testid="settings-ai-provider"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="grid min-w-0 max-w-[72ch] flex-1 gap-1">
          <h3 className="min-w-0 font-semibold text-(--text-headline)">
            AI provider, routing &amp; spend
          </h3>
          <p className="text-(length:--text-description) leading-5 text-foreground-soft">
            Choose your provider, verify credits before running a batch, track
            where spend goes, and optionally route individual stages to another
            model or effort.
          </p>
        </div>
        {state ? (
          <StatusBadge
            tone={state.effective.hasApiKey ? "positive" : "warning"}
          >
            {getAiProviderPreset(state.effective.providerId).label} ·{" "}
            {state.effective.model}
          </StatusBadge>
        ) : null}
      </div>

      <SettingsAiSpendSummary
        usage={usage}
        loading={usageLoading}
        error={usageError}
        onRefresh={() => void loadUsage()}
      />

      {state && draft ? (
        <SettingsAiProviderForm
          state={state}
          draft={draft}
          apiKeyInput={apiKeyInput}
          dirty={dirty}
          saving={saving}
          savingKey={savingKey}
          testing={testing}
          statusMessage={statusMessage}
          errorMessage={errorMessage}
          testResult={testResult}
          onProviderChange={handleProviderChange}
          onDraftChange={updateDraft}
          onApiKeyInputChange={(value) => {
            setApiKeyInput(value);
            setTestResult(null);
          }}
          onSaveKeyOnly={() => void handleSaveKeyOnly()}
          onClearKey={() => void handleClearKey()}
          onSaveSettings={() => void handleSaveSettings()}
          onTestConnection={() => void handleTestConnection()}
          onResetToEnv={() => void handleResetToEnv()}
        />
      ) : errorMessage ? (
        <p role="alert" className="text-sm text-(--warning-text)">
          {errorMessage}
        </p>
      ) : null}
    </section>
  );
}
