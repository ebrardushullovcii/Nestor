import type { JobSiteYieldMetrics } from "@nestor/contracts";
import { Link } from "react-router-dom";
import { HintTip } from "@renderer/components/ui/tooltip";
import { sourceReviewHref } from "../../lib/job-finder-route-hrefs";

function formatSpend(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return "$0.00";
  if (amount < 0.01) return "<$0.01";
  return `$${amount.toFixed(2)}`;
}

function formatSubmitRate(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "—";
  return `${Math.round(Math.min(1, Math.max(0, rate)) * 100)}%`;
}

export function hasSiteYieldActivity(
  metrics: JobSiteYieldMetrics | undefined,
): boolean {
  if (!metrics) return false;
  return (
    metrics.spendUsd > 0 ||
    metrics.aiCalls > 0 ||
    metrics.jobsFound > 0 ||
    metrics.applicationsStarted > 0
  );
}

/**
 * "45 applications sent out of 104 started on this site in the last 30
 * days": the words behind the row's and the card's "45/104 sent".
 */
export function describeSiteYieldSentHint(
  metrics: JobSiteYieldMetrics | undefined,
): string | null {
  if (!metrics || metrics.applicationsStarted <= 0) return null;
  const sent = metrics.applicationsSubmitted;
  return `${sent.toLocaleString()} ${sent === 1 ? "application" : "applications"} sent out of ${metrics.applicationsStarted.toLocaleString()} started on this site in the last ${metrics.windowDays} days`;
}

/** Progressive whole-chunk candidates for Job sites list rows so narrow widths drop complete metrics instead of clipping mid-number. */
export function formatSiteYieldRowCandidates(
  metrics: JobSiteYieldMetrics | undefined,
): string[] {
  if (!metrics || !hasSiteYieldActivity(metrics)) return [];
  const spend = metrics.spendUsd > 0 ? formatSpend(metrics.spendUsd) : null;
  const matchCountLabel = `${metrics.fit65Found.toLocaleString()} good ${metrics.fit65Found === 1 ? "match" : "matches"}`;
  const fitFull =
    metrics.fit65Found > 0
      ? matchCountLabel
      : metrics.spendUsd > 0
        ? "No good matches yet"
        : null;
  const fitCompact =
    metrics.fit65Found > 0
      ? matchCountLabel
      : metrics.spendUsd > 0
        ? "No good matches"
        : null;
  const sentFull =
    metrics.applicationsStarted > 0
      ? `${metrics.applicationsSubmitted}/${metrics.applicationsStarted} sent (${formatSubmitRate(metrics.submitRate)})`
      : null;
  const sentCompact =
    metrics.applicationsStarted > 0
      ? `${metrics.applicationsSubmitted}/${metrics.applicationsStarted} sent`
      : null;

  const variants = [
    [spend, fitFull, sentFull],
    [spend, fitCompact, sentCompact],
    [fitCompact, sentCompact],
    [fitCompact],
    spend ? [spend] : [],
  ]
    .map((parts) => parts.filter((part): part is string => Boolean(part)).join(" · "))
    .filter(Boolean);

  return [...new Set(variants)];
}

/** Compact one-line summary for Job sites list rows when 30-day data exists. */
export function formatSiteYieldRowLine(
  metrics: JobSiteYieldMetrics | undefined,
): string | null {
  return formatSiteYieldRowCandidates(metrics)[0] ?? null;
}

export function ProfileSiteYieldCard(props: {
  metrics: JobSiteYieldMetrics | undefined;
  siteLabel: string;
}) {
  const { metrics } = props;
  if (!metrics) return null;

  const costPerFitLabel =
    metrics.costPerFit65Usd !== null
      ? formatSpend(metrics.costPerFit65Usd)
      : metrics.spendUsd > 0
        ? "No matches yet"
        : "—";

  const applyLabel =
    metrics.applicationsStarted > 0
      ? `${metrics.applicationsSubmitted}/${metrics.applicationsStarted} (${formatSubmitRate(metrics.submitRate)})`
      : "—";

  return (
    <section
      aria-label="30-day source yield"
      className="grid min-w-0 gap-2.5 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--surface-well) p-3"
      data-testid="site-yield-card"
    >
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-(length:--text-small) font-semibold text-foreground">
          Last {metrics.windowDays} days
        </h3>
        <span className="text-xs text-muted-foreground">
          {metrics.aiCalls.toLocaleString()} AI{" "}
          {metrics.aiCalls === 1 ? "call" : "calls"} ·{" "}
          {metrics.jobsFound.toLocaleString()}{" "}
          {metrics.jobsFound === 1 ? "job" : "jobs"} found
        </span>
      </div>

      <div className="grid min-w-0 grid-cols-2 items-stretch gap-2 @md/site-detail:grid-cols-4">
        <div className="flex min-w-0 flex-col justify-between gap-1 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--card) px-2.5 py-2">
          <span className="truncate text-xs text-muted-foreground">Spend</span>
          <strong
            className="text-sm font-semibold tabular-nums text-foreground"
            data-testid="site-yield-spend"
          >
            {formatSpend(metrics.spendUsd)}
          </strong>
        </div>

        <div className="flex min-w-0 flex-col justify-between gap-1 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--card) px-2.5 py-2">
          <HintTip content="Jobs from this site scored 65 or higher in the last 30 days">
            <span className="truncate text-xs text-muted-foreground">
              Matches
            </span>
          </HintTip>
          <strong
            className="text-sm font-semibold tabular-nums text-foreground"
            data-testid="site-yield-fit65"
          >
            {metrics.fit65Found.toLocaleString()}
          </strong>
        </div>

        <div className="flex min-w-0 flex-col justify-between gap-1 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--card) px-2.5 py-2">
          <HintTip content="Average AI spend on this site per good match">
            <span className="truncate text-xs text-muted-foreground">
              Cost / match
            </span>
          </HintTip>
          <strong
            className={
              metrics.spendUsd > 0 && metrics.fit65Found === 0
                ? "text-sm font-semibold tabular-nums text-(--warning-text)"
                : "text-sm font-semibold tabular-nums text-foreground"
            }
            data-testid="site-yield-cost-per-fit"
          >
            {costPerFitLabel}
          </strong>
        </div>

        <div className="flex min-w-0 flex-col justify-between gap-1 rounded-(--radius-small) border border-(--surface-panel-border) bg-(--card) px-2.5 py-2">
          <HintTip
            content={
              describeSiteYieldSentHint(metrics) ??
              "Applications sent out of those started on this site"
            }
          >
            <span className="truncate text-xs text-muted-foreground">
              Sent / applied
            </span>
          </HintTip>
          <HintTip content={describeSiteYieldSentHint(metrics)}>
            <strong
              className="text-sm font-semibold tabular-nums text-foreground"
              data-testid="site-yield-submit-rate"
            >
              {applyLabel}
            </strong>
          </HintTip>
        </div>
      </div>
      <Link
        className="justify-self-start rounded-(--radius-small) text-(length:--text-small) font-medium text-(--link) hover:underline focus-ring"
        to={sourceReviewHref([{ id: metrics.siteId, label: props.siteLabel }])}
      >
        Review saved jobs in Found · All dates
      </Link>
    </section>
  );
}
