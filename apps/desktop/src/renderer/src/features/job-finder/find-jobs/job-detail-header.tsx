import type { JobDetail, TriageStage } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { HintTip } from "@renderer/components/ui/tooltip";
import { ExternalLink } from "lucide-react";
import { memo } from "react";
import { describeFullDay, describeWhere, Fit } from "../lists";
import type { describeJobDetail } from "./describe-job-detail";
import type { JobDetailPaneProps } from "./job-detail-props";
import type { TriageAction } from "./triage-actions";
import type { useDisplayedJobDetail } from "./use-displayed-job-detail";

const JobDetailActions = memo(function JobDetailActions(props: {
  actions: readonly TriageAction[];
  bulkActive: boolean;
  /** No listing address yet (the row preview before details arrive). */
  listingDisabled?: boolean;
  onMove: (to: TriageStage) => void;
  onOpenListing: () => void;
  onShowInList?: (() => void) | undefined;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {props.actions.map((action, index) => (
        <Button
          // The keycap is decoration: the name is the action alone
          // ("Shortlist", not "ShortlistS"), the key is its shortcut.
          // Never disabled while the next job's details load: the move acts
          // on the chosen row (as its key does), and a disabled flip here
          // fades the filled Shortlist through a washed-out midpoint.
          aria-keyshortcuts={action.key.toUpperCase()}
          key={action.to}
          onClick={() => props.onMove(action.to)}
          size="sm"
          title={`${action.label} · ${action.key.toUpperCase()}`}
          type="button"
          variant={index === 0 && !props.bulkActive ? "primary" : "outline"}
        >
          {action.label}
          <kbd
            aria-hidden="true"
            className="ml-1 rounded-(--radius-small) border border-current/45 px-1 font-sans text-(length:--text-tiny)"
          >
            {action.key.toUpperCase()}
          </kbd>
        </Button>
      ))}
      <Button
        disabled={props.listingDisabled}
        onClick={props.onOpenListing}
        size="sm"
        title="Open listing · O"
        type="button"
        variant="ghost"
      >
        <ExternalLink aria-hidden="true" />
        Open listing
      </Button>
      {props.onShowInList ? (
        <Button
          data-find-jobs-show-selected
          onClick={props.onShowInList}
          size="sm"
          title="Scroll the list back to this job"
          type="button"
          variant="ghost"
        >
          Show in list
        </Button>
      ) : null}
    </div>
  );
});

/**
 * The detail half of Find jobs: what the job is, why it fits or not, where
 * it is listed, and the one or two moves that make sense from its stage.
 */
export function renderJobDetailHeader(input: {
  props: JobDetailPaneProps;
  detail: Omit<ReturnType<typeof useDisplayedJobDetail>, "job">;
  job: JobDetail;
  facts: ReturnType<typeof describeJobDetail>;
}) {
  const { props, job } = input;
  const { loaded, handleOpenListing } = input.detail;
  const { score, scored, facts, pacing, pacingHint } = input.facts;
  return (
    <header
      className="grid shrink-0 gap-3 border-b border-(--surface-panel-border) px-6 py-5"
      data-detail-header-job-id={job.id}
    >
      <div className="grid min-w-0 gap-1 wrap-anywhere">
        <h2 className="font-display text-(length:--text-heading-2) font-semibold text-(--text-headline)">
          {job.title}
        </h2>
        <p className="text-(length:--text-description) text-foreground-soft">
          {job.company && props.onFilterCompany ? (
            <>
              <button
                className="inline rounded-(--radius-small) py-1 text-left font-medium text-foreground underline-offset-2 hover:underline focus-ring"
                data-filter-company-trigger
                onClick={() => props.onFilterCompany?.(job.company)}
                title={`Show all ${job.stage === "hidden" ? "hidden" : job.stage === "shortlisted" ? "shortlisted" : "found"} jobs from ${job.company}`}
                type="button"
              >
                {job.company}
              </button>
              {(() => {
                const rest = describeWhere({ ...job, company: "" });
                return rest ? ` · ${rest}` : null;
              })()}
            </>
          ) : (
            describeWhere(job)
          )}
        </p>
        {facts.length > 0 ? (
          <p className="-ml-1 flex flex-wrap items-center gap-x-3.5 gap-y-0.5 pl-1 text-(length:--text-small) text-foreground-muted [clip-path:inset(-4px_-4px_-4px_0)]">
            {facts.map((fact, index) => (
              <span className="relative max-w-full" key={`${index}:${fact}`}>
                {index > 0 ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 right-full w-3.5 text-center select-none"
                  >
                    {" · "}
                  </span>
                ) : null}
                {fact}
              </span>
            ))}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Fit
          className="justify-self-start"
          score={score}
          size="detail"
          stage={job.stage}
          stale={job.fitStale === true}
        />
        {scored ? (
          <span
            className="text-(length:--text-small) tabular-nums text-foreground-muted"
            data-fit-scored-at
            title={`Fit worked out ${describeFullDay(job.fit?.scoredAt)}`}
          >
            {scored}
          </span>
        ) : null}
        {loaded?.fit?.eligibility &&
        loaded.fit.eligibility.assessment !== "compatible" ? (
          <span
            className="inline-flex items-center gap-1.5 text-(length:--text-small) text-foreground-soft"
            title={loaded.fit.eligibility.explanation}
          >
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full bg-(--warning-text)"
            />
            {loaded.fit.eligibility.assessment === "blocked"
              ? "Eligibility mismatch"
              : "Eligibility unclear"}
          </span>
        ) : null}
        {pacing ? (
          <HintTip content={pacingHint}>
            <span
              className="text-(length:--text-small) tabular-nums text-foreground-soft"
              data-employer-pacing
              tabIndex={0}
            >
              {pacing}
            </span>
          </HintTip>
        ) : null}
        {props.reviewText !== undefined &&
        props.onRescore &&
        !props.bulkActive ? (
          <HintTip content="Preview a fresh fit assessment for this job before you confirm.">
            <Button
              disabled={!loaded}
              onClick={() => props.onRescore?.(job.id)}
              size="xs"
              type="button"
              variant="outline"
            >
              Re-score this job
            </Button>
          </HintTip>
        ) : null}
      </div>
      <JobDetailActions
        actions={props.actions}
        bulkActive={Boolean(props.bulkActive)}
        listingDisabled={!job.url}
        onMove={props.onMove}
        onOpenListing={handleOpenListing}
        onShowInList={props.onShowInList}
      />
    </header>
  );
}
