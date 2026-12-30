import type {
  RescoreSavedJobsPreview,
  RescoreSavedScope,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@renderer/components/ui/segmented-control";
import { plural } from "../lists";
import type { RescoreSavedJobsProps } from "./rescore-preview-props";
import type { useRescorePreview } from "./use-rescore-preview";

const SCOPE_OPTIONS = [
  { value: "missing_and_stale", label: "Missing & stale" },
  { value: "found", label: "Found jobs" },
  { value: "found_and_hidden", label: "Found & hidden jobs" },
] as const satisfies readonly SegmentedControlOption<RescoreSavedScope>[];

const SCOPE_WORDS: Record<RescoreSavedScope, string> = {
  missing_and_stale:
    "Only open Found jobs with no score yet or an earlier score.",
  found: "Every open job in Found.",
  found_and_hidden: "Every open job in Found and in Hidden.",
};

const usd = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/**
 * An estimate in dollars: "$0.00" when nothing runs, "<$0.01" when tiny,
 * otherwise "~$2.84" (the tilde says it is an estimate).
 */
function formatEstimateUsd(amount: number): string {
  if (!(amount > 0)) return usd.format(0);
  if (amount < 0.01) return `<${usd.format(0.01)}`;
  return `~${usd.format(amount)}`;
}

/** The quiet breakdown under the row count, only the parts that are there. */
function breakdown(preview: RescoreSavedJobsPreview): string[] {
  const parts: string[] = [];
  if (preview.scope === "found_and_hidden")
    parts.push(
      `${preview.foundCount.toLocaleString()} found`,
      `${preview.hiddenCount.toLocaleString()} hidden`,
    );
  if (preview.cachedCount > 0)
    parts.push(`${preview.cachedCount.toLocaleString()} with a current score`);
  if (preview.deferredCount > 0)
    parts.push(
      `${preview.deferredCount.toLocaleString()} with an earlier score`,
    );
  const unscored = preview.unscoredCount ?? 0;
  if (unscored > 0) parts.push(`${unscored.toLocaleString()} without a score`);
  const queuedOther = Math.max(0, preview.alreadyQueuedCount - unscored);
  if (queuedOther > 0)
    parts.push(`${queuedOther.toLocaleString()} already waiting for a score`);
  return parts;
}
export function renderRescorePreview(input: {
  props: RescoreSavedJobsProps;
  workflow: ReturnType<typeof useRescorePreview>;
}) {
  const { props } = input;
  const {
    scope,
    selection,
    state,
    submitError,
    loadPreview,
    close,
    chooseScope,
    preview,
    rowCount,
  } = input.workflow;
  return (
    <div className="grid min-w-0 gap-4 p-1" data-rescore-preview>
      {selection ? (
        <p className="text-(length:--text-small) leading-5 text-foreground-soft">
          Only the open Found jobs in this preview will be re-scored. New
          matches won’t be added. Jobs that leave Found or close will be
          skipped.
        </p>
      ) : (
        <div className="grid gap-2">
          <SegmentedControl
            label="Jobs to re-score"
            onValueChange={chooseScope}
            options={SCOPE_OPTIONS}
            value={scope}
          />
          <p className="text-(length:--text-small) leading-5 text-foreground-soft">
            <span className="font-medium text-foreground">
              {SCOPE_WORDS[scope]}
            </span>{" "}
            Applied and closed listings are left out. Current scores stay in the
            list until each new one arrives, and shortlisted, ready and
            on-screen jobs keep refreshing on their own as before.
          </p>
        </div>
      )}

      {renderRescoreEstimate(input.workflow)}
      {preview && rowCount === 0 ? (
        <p
          className="text-(length:--text-small) leading-5 text-foreground-soft"
          role="status"
        >
          No open saved jobs in this choice need a score.
        </p>
      ) : null}
      {state.kind === "error" ? (
        <div
          className="flex flex-wrap items-center gap-2 text-(length:--text-small) leading-5 text-(--destructive)"
          role="alert"
        >
          <span className="min-w-0 flex-1">{state.message}</span>
          <Button
            onClick={() => loadPreview(scope, selection)}
            size="xs"
            type="button"
            variant="outline"
          >
            Try again
          </Button>
        </div>
      ) : null}
      {submitError ? (
        <p
          className="text-(length:--text-small) leading-5 text-(--destructive)"
          role="alert"
        >
          {submitError}
        </p>
      ) : null}
      {submitError && props.onOpenAiSettings ? (
        <Button
          className="w-fit"
          onClick={() => {
            close();
            props.onOpenAiSettings?.();
          }}
          type="button"
          size="sm"
          variant="outline"
        >
          Open AI settings
        </Button>
      ) : null}
    </div>
  );
}

function renderRescoreEstimate(workflow: ReturnType<typeof useRescorePreview>) {
  const { preview, rowCount, state } = workflow;
  const parts = preview ? breakdown(preview) : [];
  return (
    <dl
      aria-busy={state.kind === "loading" || undefined}
      className="grid gap-3 rounded-(--radius-small) border border-(--border-subtle) p-3"
    >
      <div className="grid gap-0.5" data-rescore-rows>
        <dt className="text-(length:--text-small) text-foreground-soft">
          Jobs
        </dt>
        <dd className="text-base font-medium tabular-nums text-foreground">
          {preview
            ? plural(rowCount, "job")
            : state.kind === "loading"
              ? "Counting…"
              : "–"}
        </dd>
        {parts.length > 0 ? (
          <dd className="text-(length:--text-small) leading-5 tabular-nums text-foreground-soft">
            {parts.join(" · ")}
          </dd>
        ) : null}
      </div>
      <div className="grid gap-0.5" data-rescore-allowance>
        <dt className="text-(length:--text-small) text-foreground-soft">
          Estimated cost
        </dt>
        <dd className="text-base font-medium tabular-nums text-foreground">
          {preview
            ? `${formatEstimateUsd(rowCount > 0 ? preview.estimatedAllowanceUsd : 0)} OpenCode Go allowance`
            : state.kind === "loading"
              ? "Estimating…"
              : "–"}
        </dd>
        {preview && rowCount > 0 ? (
          <dd className="text-(length:--text-small) leading-5 tabular-nums text-foreground-soft">
            {[
              `${formatEstimateUsd(preview.estimatedListCostUsd)} at list price`,
              preview.modelLabel,
              `${preview.estimatedBatches.toLocaleString()} ${preview.estimatedBatches === 1 ? "batch" : "batches"}`,
            ].join(" · ")}
          </dd>
        ) : null}
        {preview && rowCount > 0 && preview.pricingAssumption ? (
          <dd
            className="text-(length:--text-small) leading-5 text-foreground-soft"
            data-rescore-pricing-assumption
            data-baseline-pricing={
              preview.usesBaselinePricing ? "true" : undefined
            }
          >
            {preview.pricingAssumption}
          </dd>
        ) : null}
      </div>
    </dl>
  );
}
