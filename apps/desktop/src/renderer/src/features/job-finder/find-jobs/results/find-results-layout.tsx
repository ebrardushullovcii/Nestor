import { useMemo } from "react";
import { ListPane, STAGE_LABEL, besideList } from "../../lists";
import type { useFindEmptyState } from "./find-empty-state";
import type { useFindBulkActions, useFindToolbar } from "./find-list-actions";
import type { useDisplayedFindSummary } from "./find-summary";
import { JobDetailPane } from "../detail/job-detail-pane";
import { type TriageAction } from "../fit/triage-actions";
import type { useFindDetailPosition } from "../detail/use-find-detail-position";
import type { useFindDetailActions } from "./use-find-moves";
import type {
  useFindFloor,
  useFindPreferences,
  useSourceView,
} from "./use-find-preferences";
import type { useFindResults } from "./use-find-results";
import type { useFindRows, useFindScoreOverrides } from "./use-find-rows";
import type { useFindSelection } from "./use-find-selection";
import type { useFindViewport } from "./use-find-viewport";
import type { usePrioritizedFit } from "../fit/use-prioritized-fit";

export function useFindLayout(input: {
  scope: ReturnType<typeof useSourceView>;
  fit: ReturnType<typeof useFindFloor>;
  selection: ReturnType<typeof useFindSelection>;
  results: ReturnType<typeof useFindResults>;
}) {
  const { stage, text } = input.scope;
  const { floor } = input.fit;
  const { selection, activeId, sheetOpen, closeSheet } = input.selection;
  const { sort, list } = input.results;

  const listDetailState = useMemo(
    () => ({
      stage,
      text,
      minFit: floor,
      sort,
      selectedIds: [...selection.ids],
      all: selection.all,
    }),
    [floor, selection.all, selection.ids, sort, stage, text],
  );
  const listBeside = besideList(list);
  const listSheetOpen = sheetOpen && activeId !== null;
  const listDetailSheet = useMemo(
    () => ({ open: listSheetOpen, onClose: closeSheet }),
    [listSheetOpen, closeSheet],
  );
  return { listDetailState, listBeside, listDetailSheet };
}

export function renderFindDetail(input: {
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  selection: ReturnType<typeof useFindSelection>;
  results: ReturnType<typeof useFindResults>;
  emptyState: ReturnType<typeof useFindEmptyState>;
  displayedSummary: ReturnType<typeof useDisplayedFindSummary>;
  detailPosition: ReturnType<typeof useFindDetailPosition>;
  scores: ReturnType<typeof useFindScoreOverrides>;
  detailActions: ReturnType<typeof useFindDetailActions>;
  layout: ReturnType<typeof useFindLayout>;
  actions: readonly TriageAction[];
}) {
  const { handleFilterCompany } = input.preferences;
  const { sourceIds, stage, review, text } = input.scope;
  const { activeId, closeSheet } = input.selection;
  const { list, selectedCount } = input.results;
  const { firstRowsComing, noJobsYet } = input.emptyState;
  const { placeholderNow } = input.displayedSummary;
  const { setDisplayedJobId, isRowInList, activeRow, showInList } =
    input.detailPosition;
  const { handleDetailLoaded } = input.scores;
  const { handleHideCompany, handleDetailRescore, handleDetailMove } =
    input.detailActions;
  const { listBeside } = input.layout;
  const { actions } = input;
  return noJobsYet ? null : (
    <JobDetailPane
      sourceIds={sourceIds}
      reviewText={review ? text : undefined}
      onRescore={handleDetailRescore}
      onDisplayedJobIdChange={setDisplayedJobId}
      onLoadedJob={handleDetailLoaded}
      fallbackRow={activeRow}
      isRowInList={isRowInList}
      onFilterCompany={handleFilterCompany}
      onHideCompany={
        stage === "found"
          ? (company) => void handleHideCompany(company)
          : undefined
      }
      onShowInList={showInList}
      actions={actions}
      jobId={activeId}
      bulkActive={selectedCount > 0}
      list={listBeside}
      listLoading={list.loading || firstRowsComing}
      firstRead={placeholderNow}
      onBack={closeSheet}
      onMove={handleDetailMove}
      stage={stage}
    />
  );
}

export function renderFindList(input: {
  scope: ReturnType<typeof useSourceView>;
  selection: ReturnType<typeof useFindSelection>;
  results: ReturnType<typeof useFindResults>;
  viewport: ReturnType<typeof useFindViewport>;
  prioritizedFit: ReturnType<typeof usePrioritizedFit>;
  emptyState: ReturnType<typeof useFindEmptyState>;
  displayedSummary: ReturnType<typeof useDisplayedFindSummary>;
  detailPosition: ReturnType<typeof useFindDetailPosition>;
  rows: ReturnType<typeof useFindRows>;
  bulk: ReturnType<typeof useFindBulkActions>;
  toolbar: ReturnType<typeof useFindToolbar>;
}) {
  const { stage } = input.scope;
  const { selection, setSelection } = input.selection;
  const { list, selectedCount, counting, matching, totalCapped } =
    input.results;
  const { revealActiveRef } = input.viewport;
  const { handleVisibleRows } = input.prioritizedFit;
  const { firstRowsComing } = input.emptyState;
  const { displayed, placeholderNow } = input.displayedSummary;
  const { visualActiveId } = input.detailPosition;
  const { handleListRetry, handleListLoadMore, renderSkeletonRow, renderRow } =
    input.rows;
  const { bulkActions } = input.bulk;
  const { listToolbar } = input.toolbar;

  return (
    <ListPane
      immediatePlaceholder={placeholderNow}
      onVisibleRows={handleVisibleRows}
      revealActiveRef={revealActiveRef}
      activeId={visualActiveId}
      counting={counting}
      bulkActions={bulkActions}
      compact
      empty={displayed.empty}
      fillStacked
      hasMore={list.nextCursor !== null}
      label={`${STAGE_LABEL[stage]} jobs`}
      loading={list.loading}
      stale={list.stale}
      error={list.error}
      onRetry={handleListRetry}
      onLoadMore={handleListLoadMore}
      onSelectionChange={setSelection}
      pending={firstRowsComing}
      renderSkeletonRow={renderSkeletonRow}
      renderRow={renderRow}
      rows={list.rows}
      selectedCount={selectedCount}
      selection={selection}
      summary={displayed.summary}
      toolbar={listToolbar}
      total={matching}
      totalCapped={totalCapped}
      // A one-line title in a compact row: 6 + 20 + 2 + 20 + 6 + 1.
      estimatedRowHeight={56}
      variableRowHeight
      windowed
    />
  );
}
