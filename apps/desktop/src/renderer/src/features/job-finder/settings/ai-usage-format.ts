import type { AiUsageWindowTotals } from "@nestor/contracts";

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(2)}`;
}

export function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio <= 0) return "0%";
  return `${Math.round(Math.min(1, ratio) * 100)}%`;
}

export function formatTokens(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
  return count.toLocaleString();
}

export function formatCallCountSummary(
  totals: Pick<AiUsageWindowTotals, "calls" | "errorCalls">,
): string {
  const base = `${totals.calls.toLocaleString()} ${totals.calls === 1 ? "call" : "calls"}`;
  if (totals.errorCalls > 0) {
    return `${base} · ${totals.errorCalls.toLocaleString()} failed`;
  }
  return base;
}

export function formatCallBreakdown(
  totals: Pick<
    AiUsageWindowTotals,
    "okCalls" | "errorCalls" | "cancelledCalls"
  >,
): string {
  return `${totals.okCalls.toLocaleString()} completed · ${totals.errorCalls.toLocaleString()} failed · ${totals.cancelledCalls.toLocaleString()} cancelled`;
}

export function formatCallBreakdownHint(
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
