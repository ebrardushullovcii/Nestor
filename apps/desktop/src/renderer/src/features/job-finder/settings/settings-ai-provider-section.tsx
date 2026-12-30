import { getAiProviderPreset } from "@nestor/contracts";

import { StatusBadge } from "../shared/status-badge";

import { SettingsSectionHeading } from "./settings-section-heading";
import { useRegisterSettingsDirtySection } from "./settings-dirty-sections";
import { SettingsAiProviderForm } from "./settings-ai-provider-form";

import { useAiProviderDraft } from "./use-ai-provider-draft";
import { useAiProviderSave } from "./use-ai-provider-save";
import { aiProviderActions } from "./ai-provider-actions";
import { useProviderUsage } from "./use-provider-usage";
import { AiProviderSpend } from "./ai-provider-spend";
export function SettingsAiProviderSection() {
  const aiBridge =
    typeof window !== "undefined" ? window.nestor?.ai : undefined;

  const model = useAiProviderDraft(aiBridge);
  const usageModel = useProviderUsage(aiBridge);
  const handleSaveSettings = useAiProviderSave(aiBridge, model);
  const {
    state,
    draft,
    apiKeyInput,
    hasDraftChanges,
    hasPendingApiKey,
    hasUnsavedChanges,
  } = model.values;
  const {
    saving,
    savingKey,
    testing,
    statusMessage,
    errorMessage,
    testResult,
  } = model.progress;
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

  const {
    handleResetToEnv,
    handleSaveKeyOnly,
    handleClearKey,
    handleTestConnection,
  } = aiProviderActions(aiBridge, model);
  const isUnconfigured = Boolean(state && !state.effective.hasApiKey);

  const providerFormNode =
    state && draft ? (
      <SettingsAiProviderForm
        values={{
          state,
          draft,
          apiKeyInput,
          dirty: hasDraftChanges,
          saving,
          savingKey,
          testing,
          statusMessage,
          errorMessage,
          testResult,
        }}
        actions={{
          onProviderChange: model.edit.handleProviderChange,
          onQuickSwitchPaid: model.edit.handleQuickSwitchPaid,
          onDraftChange: model.edit.updateDraft,
          onApiKeyInputChange: model.edit.updateApiKeyInput,
          onSaveKeyOnly: () => void handleSaveKeyOnly(),
          onClearKey: () => void handleClearKey(),
          onSaveSettings: () => void handleSaveSettings(),
          onDiscardChanges: model.edit.handleDiscardChanges,
          onTestConnection: () => void handleTestConnection(),
          onResetToEnv: () => void handleResetToEnv(),
        }}
      />
    ) : errorMessage ? (
      <p role="alert" className="text-sm text-(--warning-text)">
        {errorMessage}
      </p>
    ) : null;
  const spendSummaryNode = (
    <AiProviderSpend
      provider={{
        state,
        canTest: Boolean(draft),
        providerQuota: testResult?.providerQuota ?? null,
        testing,
      }}
      usageModel={usageModel}
      handleTestConnection={handleTestConnection}
    />
  );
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
        <AiProviderStatus state={state} />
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

function AiProviderStatus({
  state,
}: {
  state: ReturnType<typeof useAiProviderDraft>["values"]["state"];
}) {
  if (!state) return null;
  const activeEffectivePreset = getAiProviderPreset(state.effective.providerId);
  return (
    <StatusBadge tone={state.effective.hasApiKey ? "positive" : "warning"}>
      {state.effective.hasApiKey
        ? `${activeEffectivePreset?.label ?? state.effective.providerId} · ${state.effective.model}`
        : `API key needed · ${activeEffectivePreset?.label ?? state.effective.providerId}`}
    </StatusBadge>
  );
}
