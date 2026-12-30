import {
  AI_PAID_SWITCH_OPTIONS,
  getAiProviderPreset,
  type TestAiConnectionResult,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";

import { StatusBadge } from "../shared/status-badge";
import { SettingsAiStageRouting } from "./settings-ai-stage-routing";

import type { AiProviderDraft } from "./ai-provider-draft";
import type {
  AiProviderFormActions,
  AiProviderFormValues,
} from "./settings-ai-provider-form-types";

import { AiProviderFields } from "./settings-ai-provider-fields";
import {
  AiProviderKeyField,
  keyStatusLabel,
} from "./settings-ai-provider-key-field";

export function SettingsAiProviderForm({
  values,
  actions,
}: {
  values: AiProviderFormValues;
  actions: AiProviderFormActions;
}) {
  const { draft, state, testResult, statusMessage, errorMessage } = values;
  const activePreset = getAiProviderPreset(draft.providerId);
  const activeKeyInfo = keyStatusLabel(state, draft.providerId, draft.model);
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

      <AiPaidSwitchCard
        draft={draft}
        testResult={testResult}
        onQuickSwitchPaid={actions.onQuickSwitchPaid}
      />
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <AiProviderFields
          draft={draft}
          activePreset={activePreset}
          actions={actions}
        />
        <AiProviderKeyField
          values={values}
          actions={actions}
          activePreset={activePreset}
          activeKeyInfo={activeKeyInfo}
        />
      </div>
      <SettingsAiStageRouting
        defaultModel={draft.model || activePreset.defaultModel}
        defaultProviderId={draft.providerId}
        overrides={draft.stageOverrides}
        onChange={(stageOverrides) => actions.onDraftChange({ stageOverrides })}
      />

      <AiProviderFormButtons values={values} actions={actions} />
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

function AiPaidSwitchCard({
  draft,
  testResult,
  onQuickSwitchPaid,
}: {
  draft: AiProviderDraft;
  testResult: TestAiConnectionResult | null;
  onQuickSwitchPaid: AiProviderFormActions["onQuickSwitchPaid"];
}) {
  const normalizedDraftModel = draft.model.trim().toLowerCase();
  const isFreePromoModel =
    normalizedDraftModel.endsWith("-free") ||
    normalizedDraftModel.endsWith(":free");
  const isRetiredRouteError = Boolean(
    testResult &&
    !testResult.ok &&
    (testResult.httpStatus === 404 ||
      /\b404\b|not found|no longer serves|retired|model is unavailable|test another available model/iu.test(
        testResult.message,
      )),
  );
  const showPaidSwitchCard = Boolean(
    onQuickSwitchPaid && (isRetiredRouteError || isFreePromoModel),
  );
  if (!showPaidSwitchCard || !onQuickSwitchPaid) return null;
  return (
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
  );
}

function AiProviderFormButtons({
  values,
  actions,
}: {
  values: AiProviderFormValues;
  actions: AiProviderFormActions;
}) {
  const { state, apiKeyInput, dirty, saving, savingKey, testing } = values;
  const { onSaveSettings, onDiscardChanges, onTestConnection, onResetToEnv } =
    actions;
  const hasPendingApiKey = Boolean(apiKeyInput.trim());
  const hasUnsavedChanges = dirty || hasPendingApiKey;
  const saveSettingsDisabledReason =
    hasPendingApiKey && !state.encryptionAvailable
      ? "OS keychain encryption is unavailable here, so API keys cannot be saved in-app."
      : !hasUnsavedChanges
        ? "Make a provider, model, or API key change to enable saving."
        : undefined;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 border-t border-(--border) pt-3">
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
  );
}
