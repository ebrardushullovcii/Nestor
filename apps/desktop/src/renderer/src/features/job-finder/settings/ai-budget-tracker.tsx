import type { AiUsageSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Input } from "@renderer/components/ui/input";

import { useEffect, useState } from "react";

import { formatUsd } from "./ai-usage-format";
const MONTHLY_BUDGET_STORAGE_KEY = "nestor.job-finder.ai-monthly-budget-usd.v1";
const BUDGET_PRESETS_USD = [10, 25, 50, 100] as const;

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

export function useAiBudgetTarget() {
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

  return {
    monthlyBudgetUsd,
    budgetDraft,
    setBudgetDraft,
    applyBudgetTarget,
    handleBudgetSubmit,
  };
}

export function AiBudgetTracker({
  usage,
  budget,
}: {
  usage: AiUsageSummary;
  budget: ReturnType<typeof useAiBudgetTarget>;
}) {
  const {
    monthlyBudgetUsd,
    budgetDraft,
    setBudgetDraft,
    applyBudgetTarget,
    handleBudgetSubmit,
  } = budget;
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

  return (
    <div
      className="grid min-w-0 gap-3 rounded-(--radius-field) bg-(--surface-well) p-3"
      data-testid="ai-budget-tracker"
    >
      {/* Top-aligned, so a target's taller line never moves the
                presets down. */}
      <div className="grid min-w-0 items-start gap-x-6 gap-y-2 sm:grid-cols-[minmax(0,1fr)_auto]">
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
              Set an informational target to see how much of your monthly AI
              budget is left.
            </span>
          )}
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {BUDGET_PRESETS_USD.map((preset) => (
            <Button
              key={preset}
              size="sm"
              aria-pressed={monthlyBudgetUsd === preset}
              className="aria-pressed:bg-foreground/15 aria-pressed:font-semibold"
              variant="soft"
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
          <Button size="sm" variant="soft" onClick={handleBudgetSubmit}>
            Set
          </Button>
          {monthlyBudgetUsd !== null ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => applyBudgetTarget(null)}
            >
              Clear
            </Button>
          ) : null}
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
              {Math.round(budgetRatio * 100)}% used ({formatUsd(spent30d)} in
              last 30 days)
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
        Informational target only — Nestor never blocks, pauses, or caps AI
        calls when reached.
      </p>
    </div>
  );
}
