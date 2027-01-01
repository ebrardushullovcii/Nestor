import type { NavigateFunction } from "react-router-dom";

import { ShortlistApplySkips } from "../apply/shortlist-apply-skips";
import { ShortlistBatchActions } from "../apply/batch/shortlist-batch-actions";
import { shortlistTabCounts } from "./shortlist-counts";
import { ShortlistEmployerBlockers } from "../apply/employer/shortlist-employer-blockers";
import { jobsText } from "../apply/batch/shortlist-jobs-text";
import { ShortlistListEmpty } from "./shortlist-list-empty";
import { ShortlistListSearch } from "./shortlist-list-search";
import type { shortlistMaintenanceControls } from "../apply/shortlist-maintenance-controls";

import { ShortlistedJobList } from "./shortlisted-job-list";
import type { shortlistApplySummary } from "../apply/shortlist-apply-summary";
import type { shortlistMaintenanceActions } from "../apply/shortlist-maintenance-actions";
import type { useShortlistActionStatus } from "../apply/use-shortlist-action-status";
import type { useShortlistBatch } from "../apply/batch/use-shortlist-batch";
import type { useShortlistBlockerEffects } from "../apply/employer/use-shortlist-blocker-effects";
import type { useShortlistBlockerFocus } from "../apply/employer/use-shortlist-blocker-focus";
import type { useShortlistJobActions } from "../job/use-shortlist-job-actions";
import type { useShortlistKeys } from "../use-shortlist-keys";
import type { ShortlistQueue } from "./use-shortlist-queue";
import type { ApplyEmployerNeedsYouNotice } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { plural } from "../../lists/index";

interface ShortlistListBodyProps {
  queue: ShortlistQueue;
  batch: ReturnType<typeof useShortlistBatch>;
  blockerFocus: ReturnType<typeof useShortlistBlockerFocus>;
  blockers: ReturnType<typeof useShortlistBlockerEffects>;
  status: ReturnType<typeof useShortlistActionStatus>;
  summary: ReturnType<typeof shortlistApplySummary>;
  actions: ReturnType<typeof useShortlistJobActions>;
  maintenance: ReturnType<typeof shortlistMaintenanceActions>;
  maintenanceControls: ReturnType<typeof shortlistMaintenanceControls>;
  keys: ReturnType<typeof useShortlistKeys>;
  navigate: NavigateFunction;
  visualActiveId: number | null;
  rechecking: boolean;
}

function renderShortlistListNotices({
  batch,
  blockerFocus,
  blockers,
  status,
  maintenanceControls,
  navigate,
}: Pick<
  ShortlistListBodyProps,
  | "batch"
  | "blockerFocus"
  | "blockers"
  | "status"
  | "maintenanceControls"
  | "navigate"
>) {
  const { overLimit } = batch.selected;
  const { employerBlockerKey } = blockers;
  const { applyEmployerNotices, applySkips } = status;
  const { hasListMaintenance } = maintenanceControls;
  if (
    !overLimit.length &&
    employerBlockerKey === null &&
    !hasListMaintenance &&
    !applyEmployerNotices.length &&
    !applySkips.length
  ) {
    return null;
  }
  // Batch notices stay with the list and outside its toolbar, leaving the
  // resume paper's height independent of the list.
  return (
    <div
      className="grid min-w-0 gap-2 empty:hidden"
      data-shortlisted-list-notices
    >
      <ShortlistPacingNotice overLimit={overLimit} />
      <ShortlistEmployerBlockers
        {...blockers}
        {...blockerFocus}
        {...maintenanceControls}
        navigate={navigate}
      />
      <ShortlistApplyEmployerNotices
        applyEmployerNotices={applyEmployerNotices}
        navigate={navigate}
        setApplyEmployerNotices={status.setApplyEmployerNotices}
      />
      <ShortlistApplySkips
        applySkips={applySkips}
        setApplySkips={status.setApplySkips}
        jobsText={jobsText}
      />
    </div>
  );
}

export function ShortlistListBody(props: ShortlistListBodyProps) {
  const {
    queue,
    batch,
    status,
    summary,
    actions,
    maintenance,
    keys,
    navigate,
    visualActiveId,
    rechecking,
  } = props;
  const { tab, setTab } = queue.stages;
  const { list } = queue.rows;
  const { toReview } = shortlistTabCounts(list.counts);
  return (
    <ShortlistedJobList
      queue={queue}
      counts={batch.counts}
      keys={keys}
      visualActiveId={visualActiveId}
      rechecking={rechecking}
      sendsAutomatically={status.sendsAutomatically}
      bulkActions={
        <ShortlistBatchActions
          {...batch.counts}
          {...batch.selected}
          {...summary}
          {...actions}
          tab={tab}
          busy={status.busy}
          rewriteSelected={maintenance.rewriteSelected}
        />
      }
      empty={
        <ShortlistListEmpty
          {...queue.filters}
          list={list}
          tab={tab}
          approved={list.counts.resume}
          toReview={toReview}
          setTab={setTab}
          navigate={navigate}
          findJobs={{
            label: "Find jobs",
            onClick: () => void navigate("/job-finder/discovery"),
          }}
          jobsText={jobsText}
        />
      }
      toolbar={
        <ShortlistListSearch
          {...queue.filters}
          counts={list.statusCounts}
          setLinkedRow={queue.rows.setLinkedRow}
        />
      }
      notice={renderShortlistListNotices(props) ?? undefined}
    />
  );
}

function ShortlistApplyEmployerNotices({
  applyEmployerNotices,
  navigate,
  setApplyEmployerNotices,
}: {
  applyEmployerNotices: ApplyEmployerNeedsYouNotice[];
  navigate: NavigateFunction;
  setApplyEmployerNotices: (value: ApplyEmployerNeedsYouNotice[]) => void;
}) {
  return applyEmployerNotices.length > 0 ? (
    <div
      className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs leading-4 text-foreground-soft"
      data-shortlisted-apply-employer-notices
      role="status"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span>Queued other roles at employers with open Needs you items.</span>
        {applyEmployerNotices.map((notice) => (
          <button
            key={notice.employerKey}
            className="inline-flex min-h-6 max-w-full items-center py-0.5 text-left font-medium text-foreground underline decoration-current/50 underline-offset-2 hover:decoration-current"
            onClick={() =>
              void navigate(
                `/job-finder/actions?employer=${encodeURIComponent(notice.company)}`,
              )
            }
            type="button"
          >
            {`${notice.company} (${notice.openTaskCount} open)`}
          </button>
        ))}
      </div>
      <Button
        onClick={() => setApplyEmployerNotices([])}
        size="xs"
        variant="ghost"
      >
        Dismiss
      </Button>
    </div>
  ) : null;
}

function ShortlistPacingNotice({
  overLimit,
}: {
  overLimit: { company: string; count: number; remaining: number }[];
}) {
  return overLimit.length > 0 ? (
    <p
      className="flex max-h-20 items-start gap-1.5 overflow-y-auto text-xs leading-4 text-foreground-soft"
      role="status"
    >
      <span
        aria-hidden="true"
        className="inline-flex h-lh shrink-0 items-center"
      >
        <span className="size-1.5 rounded-full bg-(--warning-text)" />
      </span>
      <span className="min-w-0">
        Weekly employer limits for this batch.{" "}
        {overLimit
          .map(
            ({ company, count, remaining }) =>
              `${company} has ${plural(remaining, "slot")} left for ${plural(count, "selected job")}`,
          )
          .join(". ")}
        .
      </span>
    </p>
  ) : null;
}
