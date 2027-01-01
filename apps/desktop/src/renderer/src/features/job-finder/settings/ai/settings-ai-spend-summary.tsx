import type {
  AiProviderQuotaSnapshot,
  AiUsageSummary,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Disclosure } from "@renderer/components/ui/disclosure";

import {
  AiSpendDetails,
  AiSpendTotals,
  AiUsageBreakdown,
} from "./ai-usage-totals";
import {
  AiBudgetTracker,
  describeBudgetLeft,
  useAiBudgetTarget,
} from "./ai-budget-tracker";
import { AiProviderQuota } from "./ai-provider-quota";
export function SettingsAiSpendSummary(props: {
  usage: AiUsageSummary | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  /** Home's 30-day sent count: null while it is not read. */
  applicationsSent30d?: number | null | undefined;
  providerQuota?: AiProviderQuotaSnapshot | null | undefined;
  testingConnection?: boolean | undefined;
  onCheckLiveQuota?: (() => void) | undefined;
  activeProviderLabel?: string | undefined;
  billingUrl?: string | null | undefined;
}) {
  const {
    usage,
    loading,
    error,
    onRefresh,
    applicationsSent30d = null,
    providerQuota = null,
    testingConnection = false,
    onCheckLiveQuota,
    activeProviderLabel,
    billingUrl,
  } = props;

  const budget = useAiBudgetTarget();
  return (
    <article
      className="grid min-w-0 gap-3 border-t border-(--border) pt-4"
      data-testid="settings-ai-spend-summary"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h4 className="font-semibold text-(--text-headline)">Spending</h4>
        <Button size="sm" variant="soft" disabled={loading} onClick={onRefresh}>
          {loading ? "Refreshing…" : "Refresh"}
        </Button>
      </div>

      {error ? (
        <p role="alert" className="text-sm text-(--warning-text)">
          {error}
        </p>
      ) : null}

      {usage ? (
        <div className="grid min-w-0 gap-3">
          <AiSpendTotals usage={usage} />
          <Disclosure
            className="-ml-2"
            contentClassName="grid gap-4 pl-2"
            summary={
              budget.monthlyBudgetUsd === null
                ? "Budget, credits and details"
                : `Budget, credits and details · ${describeBudgetLeft(
                    budget.monthlyBudgetUsd - usage.last30d.estimatedCostUsd,
                    budget.monthlyBudgetUsd,
                  )}`
            }
          >
            <AiSpendDetails
              usage={usage}
              applicationsSent30d={applicationsSent30d}
            />
            <AiBudgetTracker usage={usage} budget={budget} />
            <AiProviderQuota
              providerQuota={providerQuota}
              activeProviderLabel={activeProviderLabel}
              testingConnection={testingConnection}
              onCheckLiveQuota={onCheckLiveQuota}
              billingUrl={billingUrl}
            />
            <AiUsageBreakdown usage={usage} />
          </Disclosure>
          {usage.last30d.calls === 0 ? (
            <p className="text-xs text-muted-foreground">
              No live AI calls recorded in the last 30 days yet. Spend updates
              as searches, fit checks, resume writes, and applications run.
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {loading ? "Loading AI usage ledger…" : "Usage ledger unavailable."}
        </p>
      )}
    </article>
  );
}
