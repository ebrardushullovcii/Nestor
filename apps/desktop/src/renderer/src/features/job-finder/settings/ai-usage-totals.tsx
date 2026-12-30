import type { AiUsageStageBucket, AiUsageSummary } from "@nestor/contracts";

import { HintTip } from "@renderer/components/ui/tooltip";

import {
  formatUsd,
  formatPercent,
  formatTokens,
  formatCallCountSummary,
  formatCallBreakdown,
  formatCallBreakdownHint,
} from "./ai-usage-format";
const STAGE_LABELS: Record<AiUsageStageBucket, string> = {
  discovery: "Discovery",
  fit: "Fit",
  writing: "Writing",
  apply: "Apply",
  assistant: "Assistant",
  other: "Other",
};

export function AiSpendTotals({
  usage,
  applicationsSent30d,
}: {
  usage: AiUsageSummary;
  applicationsSent30d: number | null;
}) {
  const spent30d = usage.last30d.estimatedCostUsd;
  // The same number as Home's "sent in the last 30 days".
  const applicationCountLabel =
    applicationsSent30d === null
      ? "Sent count unavailable"
      : applicationsSent30d > 0
        ? `${applicationsSent30d.toLocaleString()} sent in the last 30 days`
        : "Nothing sent in the last 30 days";
  const costPerApplicationUsd =
    usage && applicationsSent30d ? spent30d / applicationsSent30d : null;

  return (
    <div className="grid min-w-0 grid-cols-2 gap-2.5 sm:grid-cols-6 sm:*:col-span-2 sm:[&>:nth-child(n+4)]:col-span-3">
      <PeriodSpend label="Today" totals={usage.today} testId="ai-spend-today" />
      <PeriodSpend
        label="Last 7 days"
        totals={usage.last7d}
        testId="ai-spend-7d"
      />
      <div className="grid min-w-0 content-start gap-0.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2.5">
        <span className="text-xs text-muted-foreground">Last 30 days</span>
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
          <span className="text-xs text-foreground-soft">No calls yet</span>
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
  );
}

function PeriodSpend({
  label,
  totals,
  testId,
}: {
  label: string;
  totals: AiUsageSummary["today"];
  testId: string;
}) {
  return (
    <div className="grid min-w-0 content-start gap-0.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) px-3 py-2.5">
      <span className="text-xs text-muted-foreground">{label}</span>
      <strong
        className="text-base font-semibold tabular-nums text-foreground"
        data-testid={testId}
      >
        {formatUsd(totals.estimatedCostUsd)}
      </strong>
      <HintTip content={formatCallBreakdownHint(label, totals)}>
        <span
          className="justify-self-start text-xs tabular-nums text-foreground-soft"
          tabIndex={0}
        >
          {formatCallCountSummary(totals)}
        </span>
      </HintTip>
    </div>
  );
}

export function AiUsageBreakdown({ usage }: { usage: AiUsageSummary }) {
  return (
    <>
      <div
        className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3"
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
        <div className="grid min-w-0 gap-1.5" data-testid="ai-model-breakdown">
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
    </>
  );
}
