import type { JobDetail, TriageStage } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { ExternalLink } from "lucide-react";
import { memo } from "react";
import { describeWhere } from "../lists";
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
          variant={index === 0 && !props.bulkActive ? "primary" : "soft"}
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
        aria-keyshortcuts="O"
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
  const { handleOpenListing } = input.detail;
  const { facts, listedOn } = input.facts;
  return (
    <header
      className="grid shrink-0 gap-4 px-6 pt-5 pb-3"
      data-detail-header-job-id={job.id}
    >
      <div className="grid min-w-0 gap-1 wrap-anywhere">
        <h2 className="font-display text-(length:--text-heading-2) font-semibold text-(--text-headline)">
          {job.title}
        </h2>
        <p className="-ml-1 flex flex-wrap items-center gap-x-3 gap-y-1 pl-1 text-(length:--text-small) text-foreground-soft [clip-path:inset(-4px_-4px_-4px_0)]">
          {job.company && props.onFilterCompany ? (
            <button
              className="max-w-full rounded-(--radius-small) py-1 text-left font-medium text-foreground underline-offset-2 hover:underline focus-ring"
              data-filter-company-trigger
              onClick={() => props.onFilterCompany?.(job.company)}
              title={`Show all ${job.stage === "hidden" ? "hidden" : job.stage === "shortlisted" ? "shortlisted" : "found"} jobs from ${job.company}`}
              type="button"
            >
              {job.company}
            </button>
          ) : job.company ? (
            <span>{job.company}</span>
          ) : null}
          {[describeWhere({ ...job, company: "" }), ...facts]
            .filter(Boolean)
            .map((fact, index) => (
              <span className="relative max-w-full" key={`${index}:${fact}`}>
                {index > 0 || job.company ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute top-0 right-full w-3 text-center select-none"
                  >
                    {" "}
                    ·{" "}
                  </span>
                ) : null}
                {fact}
              </span>
            ))}
        </p>
        {listedOn.length > 0 ? (
          <p className="text-(length:--text-small) text-foreground-muted">
            {listedOn}
          </p>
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
