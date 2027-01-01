import { type TrackerRow } from "@nestor/contracts";
import { ListDetailLayout, ListPane } from "../../lists";
import type {
  useSetArchived,
  useSetStatus,
} from "../../application-detail/application-detail";

import { type FilterState, NO_FILTER } from "./application-list-filter";

import type {
  useApplicationsList,
  applicationCounts,
} from "./use-applications-list";

import type { applicationListDetails } from "./application-list-details";

import { ApplicationBulkActions } from "./application-bulk-actions";
import { renderApplicationListNotices } from "./application-list-notices";
import { ApplicationColumnHeaders } from "./application-row-columns";

import type { ReactNode, Dispatch, SetStateAction } from "react";
import {
  ALL_COLUMNS,
  type useApplicationsView,
} from "./application-view-preferences";
import type {
  useApplicationsSelection,
  useApplicationsSelectionEffects,
} from "./use-applications-selection";
import type { useApplicationsListInteractions } from "./use-applications-list-interactions";
import { ListEmpty } from "../../lists/status/list-empty";

/** Drawn as loading until the notice above the rows is known. */
const NO_ROWS: readonly TrackerRow[] = [];

export function ApplicationsListView({
  view,
  selectionState,
  model,
  interactions,
  tracker,
  details,
  toolbar,
  summary,
  followUp,
  followUpPending,
}: {
  view: ReturnType<typeof useApplicationsView>;
  selectionState: ReturnType<typeof useApplicationsSelection> &
    ReturnType<typeof useApplicationsSelectionEffects>;
  model: ReturnType<typeof useApplicationsList> &
    ReturnType<typeof applicationCounts>;
  interactions: ReturnType<typeof useApplicationsListInteractions>;
  tracker: {
    setArchived: ReturnType<typeof useSetArchived>;
    setStatus: ReturnType<typeof useSetStatus>;
  };
  details: ReturnType<typeof applicationListDetails>;
  toolbar: ReactNode;
  summary: ReactNode;
  followUp: ReactNode;
  /** Whether the notice above the rows is still being read. */
  followUpPending: boolean;
}) {
  const { prefs, filter, setFilter } = view;
  const { activeId, selection, listSheet, setSelection, target } =
    selectionState;
  const { query, list, groupId, total } = model;
  const { rows, selectionActions } = interactions;
  const { setArchived, setStatus } = tracker;
  const { emptyApplications, listDetail } = details;
  const {
    showColumns,
    showQuickNoReply,
    handleListRetry,
    handleListLoadMore,
    renderSkeletonRow,
    renderRow,
  } = rows;
  const {
    selectedCount,
    selecting,
    moving,
    setMoving,
    showBulkMarkNoReply,
    showBulkArchive,
    showBulkMove,
  } = selectionActions;
  return (
    <ListDetailLayout
      applicationState={{
        ...query,
        ...prefs,
        selectedIds: [...selection.ids],
        all: selection.all,
      }}
      detailId="applications-list-detail"
      detail={listDetail}
      sheet={{
        open: listSheet.open && activeId !== null,
        onClose: listSheet.close,
      }}
      table
      list={
        <ListPane<TrackerRow>
          activeId={activeId}
          bulkActions={
            <ApplicationBulkActions
              filter={filter}
              moving={moving}
              target={target}
              setMoving={setMoving}
              setArchived={setArchived}
              setSelection={setSelection}
              showBulkMarkNoReply={showBulkMarkNoReply}
              setStatus={setStatus}
              showBulkArchive={showBulkArchive}
              showBulkMove={showBulkMove}
              selectedCount={selectedCount}
            />
          }
          notice={renderApplicationListNotices({
            filter,
            groupId,
            selecting,
            list,
            moving,
            setMoving,
            setArchived,
            setStatus,
          })}
          noticeAfterSummary={followUp}
          columnHeaders={
            showColumns.length !== ALL_COLUMNS.length &&
            showColumns.some(
              (column) => column === "since" || column === "tags",
            ) ? (
              <ApplicationColumnHeaders
                columns={showColumns}
                quickActionSpace={showQuickNoReply}
              />
            ) : undefined
          }
          endNote={applicationListEndNote(filter)}
          empty={
            <ApplicationListEmpty
              filter={filter}
              setFilter={setFilter}
              total={total}
              emptyApplications={emptyApplications}
            />
          }
          estimatedRowHeight={prefs.density === "compact" ? 53 : 65}
          fillStacked
          hasMore={!followUpPending && list.nextCursor !== null}
          immediatePlaceholder={!list.countsKnown}
          label="Applications"
          loading={list.loading || followUpPending}
          error={list.error}
          onRetry={handleListRetry}
          noun="application"
          variableRowHeight
          windowed
          onLoadMore={handleListLoadMore}
          onSelectionChange={setSelection}
          renderSkeletonRow={renderSkeletonRow}
          renderRow={renderRow}
          rows={followUpPending ? NO_ROWS : list.rows}
          selectedCount={selectedCount}
          selection={selection}
          summary={summary}
          toolbar={toolbar}
          total={list.total}
          totalCapped={list.totalCapped}
        />
      }
    />
  );
}

function applicationListEndNote(filter: FilterState) {
  return filter.statuses.length > 0 ||
    filter.tag ||
    filter.company ||
    filter.activity ||
    filter.text.trim() ||
    filter.due ||
    filter.quietForDays !== null ||
    filter.archived
    ? null
    : "Applications appear here as Apply starts them.";
}

function ApplicationListEmpty({
  filter,
  setFilter,
  total,
  emptyApplications,
}: {
  filter: FilterState;
  setFilter: Dispatch<SetStateAction<FilterState>>;
  total: number;
  emptyApplications: ReactNode;
}) {
  return filter.archived ? (
    <ListEmpty
      action={{
        label: "Show active applications",
        onClick: () =>
          setFilter((current) => ({
            ...NO_FILTER,
            sort: current.sort,
          })),
      }}
      detail="Archived applications keep their receipts, answers, and timeline."
      title="No archived applications"
    />
  ) : total === 0 ? (
    emptyApplications
  ) : (
    <ListEmpty
      action={{
        label: "Clear filters",
        onClick: () =>
          setFilter((current) => ({
            ...NO_FILTER,
            sort: current.sort,
          })),
      }}
      title="No application matches these filters."
    />
  );
}
