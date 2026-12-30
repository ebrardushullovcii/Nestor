import {
  getAiProviderPreset,
  type AiProviderControlState,
  type AiProviderQuotaSnapshot,
} from "@nestor/contracts";

import { ChevronDown, ChevronUp } from "lucide-react";

import { SettingsAiSpendSummary } from "./settings-ai-spend-summary";

import type { useProviderUsage } from "./use-provider-usage";

export function AiProviderSpend({
  provider,
  usageModel,
  handleTestConnection,
}: {
  provider: {
    state: AiProviderControlState | null;
    canTest: boolean;
    providerQuota: AiProviderQuotaSnapshot | null;
    testing: boolean;
  };
  usageModel: ReturnType<typeof useProviderUsage>;
  handleTestConnection: () => Promise<void>;
}) {
  const { state, canTest, providerQuota, testing } = provider;
  const {
    usage,
    usageLoading,
    usageError,
    loadUsage,
    applicationsSent30d,
    spendExpandedWhenEmpty,
    setSpendExpandedWhenEmpty,
  } = usageModel;
  const activeEffectivePreset = state
    ? getAiProviderPreset(state.effective.providerId)
    : null;
  const isUnconfigured = Boolean(state && !state.effective.hasApiKey);
  const hasRecordedCalls = (usage?.last30d.calls ?? 0) > 0;
  const collapseEmptySpend = isUnconfigured && !hasRecordedCalls;
  if (!state) return null;
  const summary = (
    <SettingsAiSpendSummary
      usage={usage}
      loading={usageLoading}
      error={usageError}
      onRefresh={() => void loadUsage()}
      applicationsSent30d={applicationsSent30d}
      providerQuota={providerQuota}
      testingConnection={testing}
      onCheckLiveQuota={canTest ? () => void handleTestConnection() : undefined}
      activeProviderLabel={activeEffectivePreset?.label}
      billingUrl={activeEffectivePreset?.billingUrl ?? null}
    />
  );
  if (!collapseEmptySpend) return summary;
  return (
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
      {spendExpandedWhenEmpty ? summary : null}
    </div>
  );
}
