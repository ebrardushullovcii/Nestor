import type { NavigateFunction } from "react-router-dom";
import { ShortlistApplyEmployerNotices } from "./shortlist-apply-employer-notices";
import { ShortlistApplySkips } from "./shortlist-apply-skips";
import { ShortlistBatchActions } from "./shortlist-batch-actions";
import { shortlistTabCounts } from "./shortlist-counts";
import { ShortlistEmployerBlockers } from "./shortlist-employer-blockers";
import { jobsText } from "./shortlist-jobs-text";
import { ShortlistListEmpty } from "./shortlist-list-empty";
import { ShortlistListSearch } from "./shortlist-list-search";
import { shortlistMaintenanceControls } from "./shortlist-maintenance-controls";
import { ShortlistPacingNotice } from "./shortlist-pacing-notice";
import { ShortlistedJobList } from "./shortlisted-job-list";
import type { shortlistApplySummary } from "./shortlist-apply-summary";
import type { shortlistMaintenanceActions } from "./shortlist-maintenance-actions";
import type { useShortlistActionStatus } from "./use-shortlist-action-status";
import type { useShortlistBatch } from "./use-shortlist-batch";
import type { useShortlistBlockerEffects } from "./use-shortlist-blocker-effects";
import type { useShortlistBlockerFocus } from "./use-shortlist-blocker-focus";
import type { useShortlistJobActions } from "./use-shortlist-job-actions";
import type { useShortlistKeys } from "./use-shortlist-keys";
import type { ShortlistQueue } from "./use-shortlist-queue";

interface ShortlistListBodyProps {
  queue: ShortlistQueue;
  batch: ReturnType<typeof useShortlistBatch>;
  blockerFocus: ReturnType<typeof useShortlistBlockerFocus>;
  blockers: ReturnType<typeof useShortlistBlockerEffects>;
  status: ReturnType<typeof useShortlistActionStatus>;
  summary: ReturnType<typeof shortlistApplySummary>;
  actions: ReturnType<typeof useShortlistJobActions>;
  maintenance: ReturnType<typeof shortlistMaintenanceActions>;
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
  maintenance,
  queue,
  navigate,
}: Pick<
  ShortlistListBodyProps,
  | "batch"
  | "blockerFocus"
  | "blockers"
  | "status"
  | "maintenance"
  | "queue"
  | "navigate"
>) {
  const { overLimit } = batch.selected;
  const { employerBlockerKey } = blockers;
  const { applyEmployerNotices, applySkips } = status;
  const maintenanceControls = shortlistMaintenanceControls({
    ...batch.selected,
    retryResumes: maintenance.retryResumes,
    tab: queue.stages.tab,
    list: queue.rows.list,
    filtered: queue.filters.filtered,
    counting: batch.counts.counting,
    busy: status.busy,
    setRecheckConfirm: batch.recheck.setRecheckConfirm,
  });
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
          setLinkedRow={queue.rows.setLinkedRow}
        />
      }
      notice={renderShortlistListNotices(props) ?? undefined}
    />
  );
}
