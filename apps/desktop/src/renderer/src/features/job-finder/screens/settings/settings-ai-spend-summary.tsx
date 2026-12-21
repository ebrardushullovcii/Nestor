import type {
  AiProviderQuotaSnapshot,
  AiUsageStageBucket,
  AiUsageSummary,
  AiUsageWindowTotals,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";
import { HintTip } from "@renderer/components/ui/tooltip";
import { useEffect, useState } from "react";

const MONTHLY_BUDGET_STORAGE_KEY = "nestor.job-finder.ai-monthly-budget-usd.v1";
const BUDGET_PRESETS_USD = [10, 25, 50, 100] as const;

const STAGE_LABELS: Record<AiUsageStageBucket, string> = {
  discovery: "Discovery",
  fit: "Fit",
  writing: "Writing",
  apply: "Apply",
  assistant: "Assistant",
  other: "Other",
};

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0%";
  return `${Math.round(Math.min(1, ratio) * 100)}%`;
}

function formatTokens(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return count.toLocaleString();
}

function formatCallCountSummary(
  totals: Pick<AiUsageWindowTotals, "calls" | "errorCalls">,
): string {
  const base = `${totals.calls.toLocaleString()} ${totals.calls === 1 ? "call" : "calls"}`;
  if (totals.errorCalls > 0) {
    return `${base} · ${totals.errorCalls.toLocaleString()} failed`;
  }
  return base;
}

function formatCallBreakdown(
  totals: Pick<
    AiUsageWindowTotals,
    "okCalls" | "errorCalls" | "cancelledCalls"
  >,
): string {
  return `${totals.okCalls.toLocaleString()} completed · ${totals.errorCalls.toLocaleString()} failed · ${totals.cancelledCalls.toLocaleString()} cancelled`;
}

function formatCallBreakdownHint(
  periodLabel: string,
  totals: Pick<
    AiUsageWindowTotals,
    "calls" | "okCalls" | "errorCalls" | "cancelledCalls"
  >,
): string {
  const breakdown = formatCallBreakdown(totals);
  if (totals.calls === 0) {
    return `${periodLabel}: no AI calls recorded yet (${breakdown}).`;
  }
  return `${periodLabel}: ${breakdown}. Failed and cancelled requests aren't billed by your provider.`;
}

function readStoredMonthlyBudget(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(MONTHLY_BUDGET_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredMonthlyBudget(value: number | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value === null) {
      window.localStorage.removeItem(MONTHLY_BUDGET_STORAGE_KEY);
    } else {
      window.localStorage.setItem(MONTHLY_BUDGET_STORAGE_KEY, String(value));
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function resolveProviderRemaining(quota: AiProviderQuotaSnapshot): {
  remainingUsd: number | null;
  limitUsd: number | null;
} {
  if (quota.remainingUsd !== null) {
    return { remainingUsd: quota.remainingUsd, limitUsd: quota.limitUsd };
  }
  if (quota.usedUsd !== null && quota.limitUsd !== null) {
    return {
      remainingUsd: Math.max(0, quota.limitUsd - quota.usedUsd),
      limitUsd: quota.limitUsd,
    };
  }
  return { remainingUsd: null, limitUsd: quota.limitUsd };
}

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

  const [monthlyBudgetUsd, setMonthlyBudgetUsd] = useState<number | null>(() =>
    readStoredMonthlyBudget(),
  );
  const [budgetDraft, setBudgetDraft] = useState<string>(() => {
    const stored = readStoredMonthlyBudget();
    return stored !== null ? String(stored) : "";
  });

  useEffect(() => {
    const stored = readStoredMonthlyBudget();
    setMonthlyBudgetUsd(stored);
    setBudgetDraft(stored !== null ? String(stored) : "");
  }, []);

  const applyBudgetTarget = (nextValue: number | null) => {
    if (nextValue !== null && (!Number.isFinite(nextValue) || nextValue <= 0)) {
      return;
    }
    const rounded =
      nextValue !== null ? Math.round(nextValue * 100) / 100 : null;
    setMonthlyBudgetUsd(rounded);
    setBudgetDraft(rounded !== null ? String(rounded) : "");
    writeStoredMonthlyBudget(rounded);
  };

  const handleBudgetSubmit = () => {
    const cleaned = budgetDraft.replace(/[^0-9.]/gu, "").trim();
    if (!cleaned) {
      applyBudgetTarget(null);
      return;
    }
    const parsed = Number(cleaned);
    if (Number.isFinite(parsed) && parsed > 0) {
      applyBudgetTarget(parsed);
    }
  };

  const spent30d = usage?.last30d.estimatedCostUsd ?? 0;
  const dailyPace7d = usage ? usage.last7d.estimatedCostUsd / 7 : 0;
  const budgetRatio =
    monthlyBudgetUsd && monthlyBudgetUsd > 0
      ? spent30d / monthlyBudgetUsd
      : null;
  const budgetRemainingUsd =
    monthlyBudgetUsd !== null ? monthlyBudgetUsd - spent30d : null;
  const projectedDaysLeft =
    budgetRemainingUsd !== null &&
    budgetRemainingUsd > 0 &&
    dailyPace7d > 0.0001
      ? Math.floor(budgetRemainingUsd / dailyPace7d)
      : null;

  // The same number as Home's "sent in the last 30 days".
  const applicationCountLabel =
    applicationsSent30d === null
      ? "Sent count unavailable"
      : applicationsSent30d > 0
        ? `${applicationsSent30d.toLocaleString()} sent in the last 30 days`
        : "Nothing sent in the last 30 days";
  const costPerApplicationUsd =
    usage && applicationsSent30d ? spent30d / applicationsSent30d : null;

  const providerRemaining = providerQuota
    ? resolveProviderRemaining(providerQuota)
    : { remainingUsd: null, limitUsd: null };

  return (
    <article
      className="grid min-w-0 gap-3 border-t border-(--surface-panel-border) pt-4"
      data-testid="settings-ai-spend-summary"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <h4 className="font-semibold text-(--text-headline)">
            Spend, remaining budget &amp; quota
          </h4>
          <p className="max-w-[70ch] text-(length:--text-description) leading-5 text-foreground-soft">
            Recorded from every live model request across discovery, fit
            scoring, resume writing, applying, and the assistant.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={onRefresh}
        >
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
          <div className="grid min-w-0 grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
            <div className="grid min-w-0 content-start gap-0.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2.5">
              <span className="text-xs text-muted-foreground">Today</span>
              <strong
                className="text-base font-semibold tabular-nums text-foreground"
                data-testid="ai-spend-today"
              >
                {formatUsd(usage.today.estimatedCostUsd)}
              </strong>
              <HintTip content={formatCallBreakdownHint("Today", usage.today)}>
                <span
                  className="justify-self-start text-xs tabular-nums text-foreground-soft"
                  tabIndex={0}
                >
                  {formatCallCountSummary(usage.today)}
                </span>
              </HintTip>
            </div>

            <div className="grid min-w-0 content-start gap-0.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2.5">
              <span className="text-xs text-muted-foreground">Last 7 days</span>
              <strong
                className="text-base font-semibold tabular-nums text-foreground"
                data-testid="ai-spend-7d"
              >
                {formatUsd(usage.last7d.estimatedCostUsd)}
              </strong>
              <HintTip
                content={formatCallBreakdownHint("Last 7 days", usage.last7d)}
              >
                <span
                  className="justify-self-start text-xs tabular-nums text-foreground-soft"
                  tabIndex={0}
                >
                  {formatCallCountSummary(usage.last7d)}
                </span>
              </HintTip>
            </div>

            <div className="grid min-w-0 content-start gap-0.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2.5">
              <span className="text-xs text-muted-foreground">
                Last 30 days
              </span>
              <strong
                className="text-base font-semibold tabular-nums text-foreground"
                data-testid="ai-spend-30d"
              >
                {formatUsd(usage.last30d.estimatedCostUsd)}
              </strong>
              <HintTip
                content={`Tokens over the last 30 days. In: what Nestor sent the AI (prompts, job pages, your profile). Out: what the AI wrote back, including its reasoning. Calls: ${formatCallBreakdown(usage.last30d)}.`}
              >
                <span
                  className="justify-self-start text-xs tabular-nums text-foreground-soft"
                  tabIndex={0}
                >
                  {formatTokens(usage.last30d.inputTokens)} tokens in ·{" "}
                  {formatTokens(usage.last30d.outputTokens)} out
                </span>
              </HintTip>
            </div>

            <div className="grid min-w-0 content-start gap-0.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2.5">
              <HintTip content="Share of input tokens served from the provider's prompt cache over the last 30 days. More cached input means cheaper repeat calls.">
                <span className="justify-self-start text-xs text-muted-foreground">
                  30d efficiency
                </span>
              </HintTip>
              <strong
                className="text-base font-semibold text-foreground"
                data-testid="ai-efficiency-30d"
              >
                {usage.last30d.calls > 0
                  ? `${formatPercent(usage.last30d.cacheHitRate)} cached`
                  : "—"}
              </strong>
              {usage.last30d.calls > 0 ? (
                <HintTip content="Share of the AI's output tokens over the last 30 days spent on reasoning before it answered, rather than on the answer itself.">
                  <span
                    className="justify-self-start text-xs text-foreground-soft"
                    tabIndex={0}
                  >
                    {`${formatPercent(usage.last30d.reasoningShare)} of output was reasoning`}
                  </span>
                </HintTip>
              ) : (
                <span className="text-xs text-foreground-soft">
                  No calls yet
                </span>
              )}
            </div>

            <div className="grid min-w-0 content-start gap-0.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2.5">
              <HintTip content="Last 30 days of AI spend divided by the applications sent in those 30 days. It includes search, fit scoring and resume writing for jobs you didn’t apply to.">
                <span className="justify-self-start text-xs text-muted-foreground">
                  Cost / application
                </span>
              </HintTip>
              <strong
                className="text-base font-semibold text-foreground"
                data-testid="ai-cost-per-application"
              >
                {costPerApplicationUsd !== null
                  ? formatUsd(costPerApplicationUsd)
                  : "—"}
              </strong>
              <span className="text-xs text-foreground-soft">
                {applicationCountLabel}
              </span>
            </div>
          </div>

          <div
            className="grid min-w-0 gap-2.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-3"
            data-testid="ai-budget-tracker"
          >
            {/* Top-aligned, so a target's taller line never moves the
                presets down. */}
            <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
              <div className="grid min-w-0 gap-0.5">
                <span className="text-xs font-medium text-foreground">
                  Monthly budget target (optional)
                </span>
                {monthlyBudgetUsd !== null && budgetRemainingUsd !== null ? (
                  <strong
                    className={
                      budgetRemainingUsd < 0
                        ? "text-sm font-semibold text-(--warning-text)"
                        : "text-sm font-semibold text-foreground"
                    }
                    data-testid="ai-budget-remaining"
                  >
                    {budgetRemainingUsd >= 0
                      ? `${formatUsd(budgetRemainingUsd)} left of ${formatUsd(monthlyBudgetUsd)}`
                      : `${formatUsd(Math.abs(budgetRemainingUsd))} over ${formatUsd(monthlyBudgetUsd)} target`}
                  </strong>
                ) : (
                  <span
                    className="text-xs text-foreground-soft"
                    data-testid="ai-budget-remaining"
                  >
                    Set an informational target to see how much of your monthly
                    AI budget is left.
                  </span>
                )}
              </div>

              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                {BUDGET_PRESETS_USD.map((preset) => (
                  <Button
                    key={preset}
                    size="sm"
                    variant={
                      monthlyBudgetUsd === preset ? "secondary" : "outline"
                    }
                    onClick={() => applyBudgetTarget(preset)}
                  >
                    ${preset}
                  </Button>
                ))}
                <Input
                  aria-label="Monthly budget target (USD)"
                  className="h-8 w-24 text-xs"
                  inputMode="decimal"
                  placeholder="Custom $"
                  value={budgetDraft}
                  onChange={(event) => setBudgetDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      handleBudgetSubmit();
                    }
                  }}
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={handleBudgetSubmit}
                >
                  Set
                </Button>
                {/* Always in the row and only hidden with no target, so
                    choosing one never shifts the presets beside it. */}
                <Button
                  aria-hidden={monthlyBudgetUsd === null || undefined}
                  className={
                    monthlyBudgetUsd === null ? "invisible" : undefined
                  }
                  disabled={monthlyBudgetUsd === null}
                  size="sm"
                  tabIndex={monthlyBudgetUsd === null ? -1 : undefined}
                  variant="ghost"
                  onClick={() => applyBudgetTarget(null)}
                >
                  Clear
                </Button>
              </div>
            </div>

            {monthlyBudgetUsd !== null && budgetRatio !== null ? (
              <div className="grid min-w-0 gap-1">
                <div
                  aria-label="Monthly AI budget usage"
                  aria-valuemax={monthlyBudgetUsd}
                  aria-valuemin={0}
                  aria-valuenow={Math.round(spent30d * 100) / 100}
                  className="h-2 w-full overflow-hidden rounded-full bg-(--surface-panel-border)"
                  role="progressbar"
                >
                  {/* Near or over the target takes the warning token, which
                      clears 3:1 on the track in both themes; a raw amber-500
                      washed out to about 1.3:1 on the light track. */}
                  <div
                    className={
                      budgetRatio >= 0.8
                        ? "h-full rounded-full bg-(--warning-text) transition-all"
                        : "h-full rounded-full bg-primary transition-all"
                    }
                    style={{
                      width: `${Math.min(100, Math.max(0, Math.round(budgetRatio * 100)))}%`,
                    }}
                  />
                </div>
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs text-foreground-soft">
                  <span>
                    {Math.round(budgetRatio * 100)}% used ({formatUsd(spent30d)}{" "}
                    in last 30 days)
                  </span>
                  <span>
                    {dailyPace7d > 0.0001
                      ? projectedDaysLeft !== null
                        ? `~${formatUsd(dailyPace7d)}/day (7d avg) · ~${projectedDaysLeft}d left in target`
                        : `~${formatUsd(dailyPace7d)}/day (7d avg)`
                      : "Pace updates once live calls run"}
                  </span>
                </div>
              </div>
            ) : null}

            <p className="max-w-[70ch] text-xs text-muted-foreground">
              Informational target only — Nestor never blocks, pauses, or caps
              AI calls when reached.
            </p>
          </div>

          <div
            className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-(--radius-small) border border-(--surface-panel-border) px-3 py-2.5"
            data-testid="ai-provider-quota"
          >
            <div className="grid min-w-0 gap-0.5">
              <span className="text-xs font-medium text-foreground">
                Provider-reported allowance &amp; rate limits
                {activeProviderLabel ? ` (${activeProviderLabel})` : ""}
              </span>
              {providerQuota ? (
                <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-foreground-soft">
                  {providerRemaining.remainingUsd !== null ? (
                    <strong className="font-semibold text-foreground">
                      {providerRemaining.limitUsd !== null
                        ? `${formatUsd(providerRemaining.remainingUsd)} remaining of ${formatUsd(providerRemaining.limitUsd)}`
                        : `${formatUsd(providerRemaining.remainingUsd)} remaining`}
                    </strong>
                  ) : null}
                  {providerQuota.billingSource ? (
                    <span>Plan: {providerQuota.billingSource}</span>
                  ) : null}
                  {providerQuota.requestAllowanceUsd !== null ? (
                    <span>
                      Last probe cost:{" "}
                      {formatUsd(providerQuota.requestAllowanceUsd)}
                    </span>
                  ) : null}
                  {providerQuota.rateLimitRemainingRequests !== null &&
                  providerQuota.rateLimitLimitRequests !== null ? (
                    <span>
                      {providerQuota.rateLimitRemainingRequests.toLocaleString()}
                      /{providerQuota.rateLimitLimitRequests.toLocaleString()}{" "}
                      req/min left
                    </span>
                  ) : null}
                  {providerQuota.rateLimitRemainingTokens !== null &&
                  providerQuota.rateLimitLimitTokens !== null ? (
                    <span>
                      {formatTokens(providerQuota.rateLimitRemainingTokens)}/
                      {formatTokens(providerQuota.rateLimitLimitTokens)} tok/min
                      left
                    </span>
                  ) : null}
                </div>
              ) : (
                <span className="max-w-[70ch] text-(length:--text-small) leading-5 text-muted-foreground">
                  Not every API returns remaining credit balance on requests.
                  Click Check live quota to read live allowance or rate-limit
                  headers from your endpoint.
                </span>
              )}
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {onCheckLiveQuota ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={testingConnection}
                  pending={testingConnection}
                  onClick={onCheckLiveQuota}
                >
                  Check live quota
                </Button>
              ) : null}
              {billingUrl ? (
                <a
                  className="text-xs font-medium text-primary underline-offset-2 hover:underline"
                  href={billingUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  Provider billing ↗
                </a>
              ) : null}
            </div>
          </div>

          <div
            className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-4"
            data-testid="ai-stage-breakdown"
          >
            {usage.byStage.map((entry) => (
              <div
                key={entry.stage}
                className="flex min-w-0 items-baseline justify-between gap-2 rounded-(--radius-small) border border-(--surface-panel-border) px-2.5 py-2"
              >
                <span className="truncate text-xs font-medium text-foreground">
                  {STAGE_LABELS[entry.stage]}
                </span>
                <span className="shrink-0 text-xs text-foreground-soft">
                  {formatUsd(entry.estimatedCostUsd)} ·{" "}
                  {entry.calls.toLocaleString()}{" "}
                  {entry.calls === 1 ? "call" : "calls"}
                </span>
              </div>
            ))}
          </div>

          {usage.byModel.length > 0 ? (
            <div
              className="grid min-w-0 gap-1.5"
              data-testid="ai-model-breakdown"
            >
              <span className="text-xs font-medium text-muted-foreground">
                By model (last {usage.windowDays} days)
              </span>
              <div className="grid min-w-0 grid-cols-1 gap-1.5 sm:grid-cols-2">
                {usage.byModel.map((entry) => (
                  <div
                    key={`${entry.provider}:${entry.model}`}
                    className="flex min-w-0 items-baseline justify-between gap-2 rounded-(--radius-small) border border-(--surface-panel-border) px-2.5 py-1.5"
                  >
                    <span className="truncate text-xs font-medium text-foreground">
                      {entry.model}
                    </span>
                    <span className="shrink-0 text-xs text-foreground-soft">
                      {formatUsd(entry.estimatedCostUsd)} ·{" "}
                      {entry.calls.toLocaleString()}{" "}
                      {entry.calls === 1 ? "call" : "calls"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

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
