import type { AiUsageStageBucket, AiUsageSummary } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";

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

export function SettingsAiSpendSummary(props: {
  usage: AiUsageSummary | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
}) {
  const { usage, loading, error, onRefresh } = props;

  return (
    <article
      className="grid min-w-0 gap-3 border-t border-(--surface-panel-border) pt-4"
      data-testid="settings-ai-spend-summary"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="grid min-w-0 gap-0.5">
          <h4 className="font-semibold text-(--text-headline)">
            Spend &amp; usage ledger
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
          <div className="grid min-w-0 grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="grid min-w-0 gap-0.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2.5">
              <span className="text-xs text-muted-foreground">Today</span>
              <strong
                className="text-base font-semibold text-foreground"
                data-testid="ai-spend-today"
              >
                {formatUsd(usage.today.estimatedCostUsd)}
              </strong>
              <span className="text-xs text-foreground-soft">
                {usage.today.calls.toLocaleString()}{" "}
                {usage.today.calls === 1 ? "call" : "calls"}
              </span>
            </div>

            <div className="grid min-w-0 gap-0.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2.5">
              <span className="text-xs text-muted-foreground">Last 7 days</span>
              <strong
                className="text-base font-semibold text-foreground"
                data-testid="ai-spend-7d"
              >
                {formatUsd(usage.last7d.estimatedCostUsd)}
              </strong>
              <span className="text-xs text-foreground-soft">
                {usage.last7d.calls.toLocaleString()}{" "}
                {usage.last7d.calls === 1 ? "call" : "calls"}
              </span>
            </div>

            <div className="grid min-w-0 gap-0.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2.5">
              <span className="text-xs text-muted-foreground">
                Last 30 days
              </span>
              <strong
                className="text-base font-semibold text-foreground"
                data-testid="ai-spend-30d"
              >
                {formatUsd(usage.last30d.estimatedCostUsd)}
              </strong>
              <span className="text-xs text-foreground-soft">
                {formatTokens(usage.last30d.inputTokens)} in ·{" "}
                {formatTokens(usage.last30d.outputTokens)} out
              </span>
            </div>

            <div className="grid min-w-0 gap-0.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2.5">
              <span className="text-xs text-muted-foreground">
                30d efficiency
              </span>
              <strong
                className="text-base font-semibold text-foreground"
                data-testid="ai-efficiency-30d"
              >
                {formatPercent(usage.last30d.cacheHitRate)} cached
              </strong>
              <span className="text-xs text-foreground-soft">
                {formatPercent(usage.last30d.reasoningShare)} reasoning out
              </span>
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
                  {entry.calls.toLocaleString()}
                </span>
              </div>
            ))}
          </div>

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
