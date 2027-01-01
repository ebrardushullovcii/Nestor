import type { Tab, useShortlistTab } from "./list/use-shortlist-tab";
import type { ReactNode } from "react";
import { useMemo, useState, useRef } from "react";
import { useToast } from "@renderer/components/ui/toast";
import { LockedScreenLayout } from "../shared/layout/locked-screen-layout";
import { ListDetailLayout } from "../lists";
import { jobsText } from "./apply/batch/shortlist-jobs-text";
import { shortlistApplySummary } from "./apply/shortlist-apply-summary";
import { shortlistDetailSummary } from "./job/shortlist-detail-summary";
import { shortlistTabCounts } from "./list/shortlist-counts";
import { ShortlistDetail } from "./job/shortlist-detail";
import { ShortlistHeading } from "./shortlist-heading";
import { ShortlistListBody } from "./list/shortlist-list-body";
import { shortlistMaintenanceControls } from "./apply/shortlist-maintenance-controls";
import { shortlistMaintenanceActions } from "./apply/shortlist-maintenance-actions";
import { ShortlistRecheckDialog } from "./apply/shortlist-recheck-dialog";

import { useShortlistActionStatus } from "./apply/use-shortlist-action-status";
import { useShortlistBatch } from "./apply/batch/use-shortlist-batch";
import { useShortlistBlockerEffects } from "./apply/employer/use-shortlist-blocker-effects";
import { useShortlistBlockerFocus } from "./apply/employer/use-shortlist-blocker-focus";
import { useShortlistContinuity } from "./use-shortlist-continuity";
import { useShortlistEmptyRecovery } from "./list/use-shortlist-empty-recovery";
import { useShortlistHeaderAction } from "./use-shortlist-header-action";
import { useShortlistJobActions } from "./job/use-shortlist-job-actions";
import { useShortlistKeys } from "./use-shortlist-keys";
import { useShortlistQueue } from "./list/use-shortlist-queue";

import { useShortlistRouteTargets } from "./use-shortlist-route-targets";
import { usePrefetchResumes } from "./resume/loading/resume-view-cache";
import { useResume } from "./resume/use-resume";
import type { ShortlistedRow } from "@nestor/contracts";

export function ShortlistedScreen() {
  const toast = useToast();
  const queue = useShortlistQueue();
  const { list, activeId, selection, setSelection, filter } = queue.rows;
  const { tab, tabs } = queue.stages;
  const { sheet } = queue.layout;
  const { text, sort } = queue.filters;
  const status = useShortlistActionStatus();
  const { busy, setBusy, sendsAutomatically } = status;
  const blockerFocus = useShortlistBlockerFocus();
  const { hasTargetedRoute } = useShortlistContinuity(queue);
  const resume = useShortlistResumeSelection({ activeId, list });
  const { view, displayedJobId } = resume;
  const batch = useShortlistBatch(queue);
  const blockers = useShortlistBlockerEffects({
    ...blockerFocus,
    list,
    bulkReadyTotal: batch.ready.bulkReadyTotal,
  });
  const { activeRow, displayedRow } = useDisplayedShortlistRow({
    list,
    activeId,
    view,
  });
  const { navigate } = useShortlistRouteTargets(
    queue,
    hasTargetedRoute,
    toast.showToast,
  );
  const actions = useShortlistJobActions(
    {
      tabs,
      list,
      activeId,
      displayedJobId,
      view,
      selection,
      tab,
      text,
      filter,
      sort,
      busy,
    },
    status,
    toast,
    queue.rows.setSettled,
  );
  const { latest, approveAndApply } = actions;
  const maintenance = shortlistMaintenanceActions({
    busy,
    setBusy,
    selection,
    list,
    filter,
    sort,
    setSelection,
    showToast: toast.showToast,
    selecting: batch.selected.selecting,
  });
  const keys = useShortlistKeys({
    ...queue.rows,
    latest,
    approveAndApply,
    sheet,
  });
  const listDetailState = useMemo(
    () => ({
      stage: tab,
      text,
      selectedIds: [...selection.ids],
      all: selection.all,
    }),
    [tab, text, selection.ids, selection.all],
  );
  const recovery = useShortlistEmptyRecovery({
    ...queue.rows,
    ...queue.filters,
    ...queue.layout,
    tab,
    latest,
  });
  const { summary, detail, header, maintenanceControls } =
    useShortlistPresentation({
      queue,
      batch,
      blockers,
      status,
      actions,
      view,
      activeRow,
      displayedRow,
      maintenance,
    });
  const { nothingInTab, rechecking } = recovery;
  return (
    <ShortlistLayout
      queue={queue}
      header={header}
      nothingInTab={nothingInTab}
      listDetailState={listDetailState}
      detail={
        nothingInTab ? null : (
          <ShortlistDetail
            {...actions}
            {...resume}
            {...recovery}
            {...detail}
            activeId={activeId}
            busy={busy}
            displayedRow={displayedRow}
            list={list}
            selectedCount={batch.counts.selectedCount}
            sendsAutomatically={sendsAutomatically}
            setCompanyFilter={queue.filters.setCompanyFilter}
            sheet={sheet}
          />
        )
      }
      list={
        <ShortlistListBody
          queue={queue}
          batch={batch}
          blockerFocus={blockerFocus}
          blockers={blockers}
          status={status}
          summary={summary}
          actions={actions}
          maintenance={maintenance}
          maintenanceControls={maintenanceControls}
          keys={keys}
          navigate={navigate}
          visualActiveId={resume.visualActiveId}
          rechecking={rechecking}
        />
      }
      dialog={
        <ShortlistRecheckDialog
          {...batch.recheck}
          retryResumes={maintenance.retryResumes}
        />
      }
    />
  );
}

interface ShortlistLayoutProps {
  queue: ReturnType<typeof useShortlistQueue>;
  header: ReturnType<typeof useShortlistHeaderAction>;
  nothingInTab: boolean;
  listDetailState: {
    stage: Tab;
    text: string;
    selectedIds: number[];
    all: boolean;
  };
  detail: ReactNode;
  list: ReactNode;
  dialog: ReactNode;
}

function ShortlistLayout({
  queue,
  header,
  nothingInTab,
  listDetailState,
  detail,
  list: content,
  dialog,
}: ShortlistLayoutProps) {
  const { reading, sheet } = queue.layout;
  const { list, activeId } = queue.rows;
  return (
    <LockedScreenLayout
      contentClassName="flex flex-col overflow-hidden"
      lockContentHeight
      lockStacked
      topClassName="pb-1"
      topContent={
        <ShortlistHeading
          {...queue.layout}
          {...queue.filters}
          {...queue.stages}
          {...shortlistTabCounts(list.counts)}
          {...header}
          activeId={activeId}
          approved={list.counts.resume}
          list={list}
        />
      }
    >
      <ListDetailLayout
        // An empty tab uses the whole screen for its list's way onward.
        columnsClassName={
          nothingInTab
            ? "split:grid-cols-[minmax(0,1fr)]"
            : reading.columnsClassName
        }
        detailId="shortlisted-list-detail"
        rootRef={reading.ref}
        rootStyle={reading.style}
        sheet={{ open: sheet.open && activeId !== null, onClose: sheet.close }}
        sheetAlways={reading.sheet}
        sheetOverAssistant
        state={listDetailState}
        detail={detail}
        list={content}
      />
      {dialog}
    </LockedScreenLayout>
  );
}

interface ShortlistPresentationInput {
  queue: ReturnType<typeof useShortlistQueue>;
  batch: ReturnType<typeof useShortlistBatch>;
  blockers: ReturnType<typeof useShortlistBlockerEffects>;
  status: ReturnType<typeof useShortlistActionStatus>;
  actions: ReturnType<typeof useShortlistJobActions>;
  maintenance: ReturnType<typeof shortlistMaintenanceActions>;
  view: ReturnType<typeof useShortlistResumeSelection>["view"];
  activeRow: ReturnType<typeof useDisplayedShortlistRow>["activeRow"];
  displayedRow: ReturnType<typeof useDisplayedShortlistRow>["displayedRow"];
}

function useShortlistPresentation({
  queue,
  batch,
  blockers,
  status,
  actions,
  view,
  activeRow,
  displayedRow,
  maintenance,
}: ShortlistPresentationInput) {
  const { tab } = queue.stages;
  const { list, activeId } = queue.rows;
  const { reading } = queue.layout;
  const { filtered, shortlistStatus } = queue.filters;
  const { sendsAutomatically, busy } = status;
  const { apply } = actions;
  const summary = shortlistApplySummary({
    ...batch.ready,
    ...batch.selected,
    ...blockers,
    ...batch.counts,
    shortlistStatus,
    list,
    jobsText,
    sendsAutomatically,
    tab,
  });
  const detail = shortlistDetailSummary({
    view,
    displayedRow,
    reading,
    list,
    filtered,
    activeRow,
    activeId,
    bulkReadyTotal: batch.ready.bulkReadyTotal,
  });
  const header = useShortlistHeaderAction({
    ...summary,
    ...detail,
    ...batch.counts,
    ...batch.ready,
    tab,
    list,
    shortlistStatus,
    sendsAutomatically,
    busy,
    apply,
  });
  const maintenanceControls = shortlistMaintenanceControls({
    ...batch.selected,
    retryResumes: maintenance.retryResumes,
    tab,
    list,
    filtered,
    counting: batch.counts.counting,
    busy,
    setRecheckConfirm: batch.recheck.setRecheckConfirm,
  });
  return {
    summary,
    detail,
    header: {
      ...header,
      pageActions: maintenanceControls.recheckMenu ? (
        <>
          {header.pageActions}
          {maintenanceControls.recheckMenu}
        </>
      ) : (
        header.pageActions
      ),
    },
    maintenanceControls,
  };
}

function useShortlistResumeSelection({
  activeId,
  list,
}: {
  activeId: number | null;
  list: ReturnType<typeof useShortlistTab>["list"];
}) {
  const view = useResume(activeId);
  usePrefetchResumes(list.rows, activeId, !list.loading);
  const [displayedJobId, setDisplayedJobId] = useState<number | null>(null);
  const visualActiveId =
    activeId !== null &&
    displayedJobId !== null &&
    list.rows.some((row) => row.id === displayedJobId)
      ? displayedJobId
      : activeId;

  return { view, displayedJobId, setDisplayedJobId, visualActiveId };
}

function useDisplayedShortlistRow({
  list,
  activeId,
  view,
}: {
  list: ReturnType<typeof useShortlistTab>["list"];
  activeId: number | null;
  view: ReturnType<typeof useResume>;
}) {
  const activeRow = list.rows.find((row) => row.id === activeId);
  const lastDisplayedRowRef = useRef<ShortlistedRow | undefined>(undefined);
  // Keep ResumePane's row-derived notices (application failure, employer Needs you)
  // matched to `view.job.id` across list reloads or filter switches so banners
  // never flicker out for a frame and reflow CompactNoteStrip / the paper.
  const displayedRow =
    (view.job ? list.rows.find((row) => row.id === view.job!.id) : activeRow) ??
    (view.job && lastDisplayedRowRef.current?.id === view.job.id
      ? lastDisplayedRowRef.current
      : undefined);
  if (displayedRow) lastDisplayedRowRef.current = displayedRow;
  // Explicit selections and exclusions only come from loaded rows.

  return { activeRow, displayedRow };
}
