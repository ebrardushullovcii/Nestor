import {
  UpdateAiProviderSettingsInputSchema,
  getAiProviderPreset,
  type AiPaidSwitchOption,
  type AiProviderControlState,
  type AiProviderPresetId,
  type AiStageOverrides,
  type AiUsageSummary,
  type TestAiConnectionResult,
} from "@nestor/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { StatusBadge } from "../../components/status-badge";
import { createReadCache } from "./settings-read-cache";
import { SettingsSectionHeading } from "./settings-section-heading";
import { useRegisterSettingsDirtySection } from "./settings-dirty-sections";
import {
  SettingsAiProviderForm,
  type AiProviderDraft,
} from "./settings-ai-provider-form";
import { SettingsAiSpendSummary } from "./settings-ai-spend-summary";
import { sentInLastThirtyDays } from "@renderer/features/home/home-sent";
import { announceAiProviderStateChanged } from "../../components/ai-connection-status";

function normalizeStageOverrides(
  overrides: AiStageOverrides,
): AiStageOverrides {
  const entries = Object.entries(overrides)
    .filter(([, entry]) =>
      Boolean(
        entry &&
          (entry.providerId ||
            entry.baseUrl?.trim() ||
            entry.apiMode ||
            entry.model?.trim() ||
            entry.reasoningEffort),
      ),
    )
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([stage, entry]) => [
      stage,
      {
        providerId: entry?.providerId ?? null,
        baseUrl: entry?.baseUrl?.trim() || null,
        apiMode: entry?.apiMode ?? null,
        model: entry?.model?.trim() || null,
        reasoningEffort: entry?.reasoningEffort ?? null,
      },
    ]);
  return Object.fromEntries(entries) as AiStageOverrides;
}

function areDraftsEqual(
  left: AiProviderDraft,
  right: AiProviderDraft,
): boolean {
  return (
    left.providerId === right.providerId &&
    left.baseUrl.trim() === right.baseUrl.trim() &&
    left.apiMode === right.apiMode &&
    left.model.trim() === right.model.trim() &&
    left.reasoningEffort === right.reasoningEffort &&
    JSON.stringify(normalizeStageOverrides(left.stageOverrides)) ===
      JSON.stringify(normalizeStageOverrides(right.stageOverrides))
  );
}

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

const providerStateCache = createReadCache<AiProviderControlState>();
const usageCache = createReadCache<AiUsageSummary>();

export function SettingsAiProviderSection() {
  const aiBridge =
    typeof window !== "undefined" ? window.nestor?.ai : undefined;

  const [state, setState] = useState<AiProviderControlState | null>(() =>
    providerStateCache.read(aiBridge),
  );
  const [draft, setDraft] = useState<AiProviderDraft | null>(() =>
    state ? seedDraftFromState(state) : null,
  );
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [savingKey, setSavingKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<TestAiConnectionResult | null>(
    null,
  );

  // Revision counters keep edits typed while a save is in flight from being
  // overwritten when the earlier save response resolves.
  const draftRevisionRef = useRef(0);
  const keyRevisionRef = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const apiKeyInputRef = useRef(apiKeyInput);
  apiKeyInputRef.current = apiKeyInput;

  const [usage, setUsage] = useState<AiUsageSummary | null>(() =>
    usageCache.read(aiBridge),
  );
  const [applicationsSent30d, setApplicationsSent30d] = useState<
    number | null
  >(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  const [spendExpandedWhenEmpty, setSpendExpandedWhenEmpty] = useState(false);

  const loadUsage = useCallback(async () => {
    if (!aiBridge) return;
    setUsageLoading(true);
    setUsageError(null);
    try {
      // The denominator is Home's own 30-day sent count: one per tracked
      // job sent in the window. Summing per-site yields counted a job once
      // for every site that listed it, and counted application records
      // rather than sent jobs (399 here beside Home's 336).
      const homeBridge = window.nestor?.home;
      const [summary, home] = await Promise.all([
        aiBridge.getUsageSummary({ windowDays: 30 }),
        typeof homeBridge?.summary === "function"
          ? Promise.resolve(
              homeBridge.summary({
                utcOffsetMinutes: -new Date().getTimezoneOffset(),
              }),
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
      usageCache.write(aiBridge, summary);
      setUsage(summary);
      setApplicationsSent30d(home ? sentInLastThirtyDays(home.recent) : null);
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
      const revision = draftRevisionRef.current;
      const next = await aiBridge.getState();
      setState(next);
      // The form may already be open on the last read: keep what was typed.
      if (draftRevisionRef.current === revision)
        setDraft(seedDraftFromState(next));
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
  }, [aiBridge, loadState]);

  useEffect(() => {
    if (aiBridge && state) providerStateCache.write(aiBridge, state);
  }, [aiBridge, state]);

  useEffect(() => {
    if (!aiBridge) return;
    void loadUsage();
  }, [aiBridge, loadUsage]);

  const seededDraft = useMemo(
    () => (state ? seedDraftFromState(state) : null),
    [state],
  );
  const hasDraftChanges = Boolean(
    draft && seededDraft && !areDraftsEqual(draft, seededDraft),
  );
  const hasPendingApiKey = Boolean(apiKeyInput.trim());
  const hasUnsavedChanges = hasDraftChanges || hasPendingApiKey;

  const handleSaveSettings = useCallback(async (): Promise<boolean> => {
    const currentDraft = draftRef.current;
    const currentState = stateRef.current;
    if (!aiBridge || !currentDraft || !currentState) return false;

    const currentSeeded = seedDraftFromState(currentState);
    const draftChanged = !areDraftsEqual(currentDraft, currentSeeded);
    const trimmedKey = apiKeyInputRef.current.trim();
    if (!draftChanged && !trimmedKey) return true;

    if (trimmedKey && !currentState.encryptionAvailable) {
      setErrorMessage(
        "OS keychain encryption is unavailable here, so API keys cannot be saved in-app. Set NESTOR_AI_API_KEY in your environment instead.",
      );
      return false;
    }

    const settingsPayload = {
      configuredInApp: true,
      providerId: currentDraft.providerId,
      baseUrl: currentDraft.baseUrl.trim() || null,
      apiMode: currentDraft.apiMode,
      model: currentDraft.model.trim(),
      reasoningEffort: currentDraft.reasoningEffort,
      stageOverrides: normalizeStageOverrides(currentDraft.stageOverrides),
    };

    // Validate before touching the keychain so a bad base URL never half-commits a key.
    if (draftChanged) {
      const parsed =
        UpdateAiProviderSettingsInputSchema.safeParse(settingsPayload);
      if (!parsed.success) {
        setErrorMessage(
          parsed.error.issues[0]?.message ??
            "Check your AI provider settings before saving.",
        );
        return false;
      }
    }

    const saveDraftRevision = draftRevisionRef.current;
    const saveKeyRevision = keyRevisionRef.current;
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      if (trimmedKey) {
        const afterKey = await aiBridge.saveApiKey({
          providerId: currentDraft.providerId,
          apiKey: trimmedKey,
        });
        setState(afterKey);
        announceAiProviderStateChanged();
        if (keyRevisionRef.current === saveKeyRevision) {
          setApiKeyInput("");
        }
        // Only a key was entered while using bundled/.env.local defaults: save
        // the key without switching away from bundled/.env.local routing.
        if (!draftChanged && !currentState.settings.configuredInApp) {
          setStatusMessage("API key saved in your OS keychain.");
          return true;
        }
      }

      if (draftChanged || currentState.settings.configuredInApp) {
        const next = await aiBridge.updateSettings(settingsPayload);
        setState(next);
        announceAiProviderStateChanged();
        if (draftRevisionRef.current === saveDraftRevision) {
          setDraft(seedDraftFromState(next));
        }
        setStatusMessage(
          "AI provider and routing saved. Applies on the next call.",
        );
      }
      return true;
    } catch (reason) {
      setErrorMessage(
        reason instanceof Error
          ? reason.message
          : "Could not save AI provider settings.",
      );
      return false;
    } finally {
      setSaving(false);
    }
  }, [aiBridge]);

  useRegisterSettingsDirtySection({
    anchorId: "settings-ai-provider",
    dirtyReason:
      hasPendingApiKey && !hasDraftChanges
        ? "Unsaved API key in AI provider"
        : "Unsaved changes in AI provider",
    isDirty: Boolean(aiBridge) && hasUnsavedChanges,
    isSaveDisabled: Boolean(
      hasPendingApiKey && state && !state.encryptionAvailable,
    ),
    isSaving: saving || savingKey,
    label: "AI provider",
    onSave: handleSaveSettings,
    order: -1,
    saveLabel: "Save AI settings",
  });

  if (!aiBridge) {
    return null;
  }

  const updateDraft = (patch: Partial<AiProviderDraft>) => {
    draftRevisionRef.current += 1;
    setDraft((current) => (current ? { ...current, ...patch } : current));
    setStatusMessage(null);
    setErrorMessage(null);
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
    keyRevisionRef.current += 1;
    setApiKeyInput("");
  };

  const handleQuickSwitchPaid = (option: AiPaidSwitchOption) => {
    const providerChanged = draft?.providerId !== option.providerId;
    updateDraft({
      providerId: option.providerId,
      baseUrl: option.baseUrl,
      apiMode: option.apiMode,
      model: option.model,
    });
    if (providerChanged) {
      keyRevisionRef.current += 1;
      setApiKeyInput("");
    }
    const targetKey = state?.keys.find(
      (entry) => entry.providerId === option.providerId,
    );
    const needsKey = !targetKey || targetKey.source === "none";
    setStatusMessage(
      needsKey
        ? `Switched draft to ${option.label}. Paste your ${getAiProviderPreset(option.providerId).label} API key below, then click Save AI settings.`
        : `Switched draft to ${option.label} (existing key kept). Click Save AI settings to apply.`,
    );
  };

  const handleDiscardChanges = () => {
    if (!state) return;
    draftRevisionRef.current += 1;
    keyRevisionRef.current += 1;
    setDraft(seedDraftFromState(state));
    setApiKeyInput("");
    setStatusMessage(null);
    setErrorMessage(null);
    setTestResult(null);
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
      draftRevisionRef.current += 1;
      keyRevisionRef.current += 1;
      setState(next);
      announceAiProviderStateChanged();
      setDraft(seedDraftFromState(next));
      setApiKeyInput("");
      setStatusMessage("Reverted to default settings.");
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
    const saveKeyRevision = keyRevisionRef.current;
    setSavingKey(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const next = await aiBridge.saveApiKey({
        providerId: draft.providerId,
        apiKey: apiKeyInput.trim(),
      });
      setState(next);
      announceAiProviderStateChanged();
      if (keyRevisionRef.current === saveKeyRevision) {
        setApiKeyInput("");
      }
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
      announceAiProviderStateChanged();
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

  const activeEffectivePreset = state
    ? getAiProviderPreset(state.effective.providerId)
    : null;
  const isUnconfigured = Boolean(state && !state.effective.hasApiKey);
  const hasRecordedCalls = (usage?.last30d.calls ?? 0) > 0;
  const collapseEmptySpend = isUnconfigured && !hasRecordedCalls;

  const providerFormNode =
    state && draft ? (
      <SettingsAiProviderForm
        state={state}
        draft={draft}
        apiKeyInput={apiKeyInput}
        dirty={hasDraftChanges}
        saving={saving}
        savingKey={savingKey}
        testing={testing}
        statusMessage={statusMessage}
        errorMessage={errorMessage}
        testResult={testResult}
        onProviderChange={handleProviderChange}
        onQuickSwitchPaid={handleQuickSwitchPaid}
        onDraftChange={updateDraft}
        onApiKeyInputChange={(value) => {
          keyRevisionRef.current += 1;
          setApiKeyInput(value);
          setStatusMessage(null);
          setErrorMessage(null);
          setTestResult(null);
        }}
        onSaveKeyOnly={() => void handleSaveKeyOnly()}
        onClearKey={() => void handleClearKey()}
        onSaveSettings={() => void handleSaveSettings()}
        onDiscardChanges={handleDiscardChanges}
        onTestConnection={() => void handleTestConnection()}
        onResetToEnv={() => void handleResetToEnv()}
      />
    ) : errorMessage ? (
      <p role="alert" className="text-sm text-(--warning-text)">
        {errorMessage}
      </p>
    ) : null;

  const spendSummaryNode = state ? (
    collapseEmptySpend ? (
      <div
        className="grid min-w-0 gap-3 border-t border-(--border) pt-3"
        data-testid="settings-ai-spend-collapsed"
      >
        <button
          aria-expanded={spendExpandedWhenEmpty}
          className="flex min-h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-(--radius-small) px-1 py-1 text-left text-(length:--text-small) font-medium text-foreground-soft transition-colors hover:text-foreground focus-ring"
          onClick={() => setSpendExpandedWhenEmpty((open) => !open)}
          type="button"
        >
          <span>
            Spend, remaining budget &amp; quota{" "}
            <span className="font-normal text-foreground-muted">
              · No calls yet
            </span>
          </span>
          {spendExpandedWhenEmpty ? (
            <ChevronUp aria-hidden="true" className="size-4 shrink-0" />
          ) : (
            <ChevronDown aria-hidden="true" className="size-4 shrink-0" />
          )}
        </button>
        {spendExpandedWhenEmpty ? (
          <SettingsAiSpendSummary
            usage={usage}
            loading={usageLoading}
            error={usageError}
            onRefresh={() => void loadUsage()}
            applicationsSent30d={applicationsSent30d}
            providerQuota={testResult?.providerQuota ?? null}
            testingConnection={testing}
            onCheckLiveQuota={
              draft ? () => void handleTestConnection() : undefined
            }
            activeProviderLabel={activeEffectivePreset?.label}
            billingUrl={activeEffectivePreset?.billingUrl ?? null}
          />
        ) : null}
      </div>
    ) : (
      <SettingsAiSpendSummary
        usage={usage}
        loading={usageLoading}
        error={usageError}
        onRefresh={() => void loadUsage()}
        applicationsSent30d={applicationsSent30d}
        providerQuota={testResult?.providerQuota ?? null}
        testingConnection={testing}
        onCheckLiveQuota={draft ? () => void handleTestConnection() : undefined}
        activeProviderLabel={activeEffectivePreset?.label}
        billingUrl={activeEffectivePreset?.billingUrl ?? null}
      />
    )
  ) : null;

  return (
    <section
      className="grid min-w-0 content-start gap-4 outline-none"
      data-testid="settings-ai-provider"
      id="settings-ai-provider"
      tabIndex={-1}
    >
      <SettingsSectionHeading
        description="Choose your provider, verify credits before running a batch, track where spend goes, and optionally route individual stages to another model or effort. Changes here stay pending until you save them."
        title="AI provider, routing & spend"
      >
        {state ? (
          <StatusBadge
            tone={state.effective.hasApiKey ? "positive" : "warning"}
          >
            {state.effective.hasApiKey
              ? `${activeEffectivePreset?.label ?? state.effective.providerId} · ${state.effective.model}`
              : `API key needed · ${activeEffectivePreset?.label ?? state.effective.providerId}`}
          </StatusBadge>
        ) : null}
      </SettingsSectionHeading>

      {isUnconfigured ? (
        <>
          {providerFormNode}
          {spendSummaryNode}
        </>
      ) : (
        <>
          {spendSummaryNode}
          {providerFormNode}
        </>
      )}
    </section>
  );
}
