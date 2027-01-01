import { useState } from "react";
import { countSelected, isSelecting } from "../../lists";
import type { useSetStatus } from "../../application-detail/application-detail";

import type {
  useApplicationsList,
  applicationCounts,
} from "./use-applications-list";

import {
  useApplicationRowActions,
  useApplicationRowRenderers,
} from "./use-application-row-renderers";

import type { useApplicationsView } from "./application-view-preferences";
import type {
  useApplicationsSelection,
  useApplicationsSelectionEffects,
} from "./use-applications-selection";
import { isSelected, type ListSelection } from "../../lists/index";
import type { FilterState } from "./application-list-filter";

export function useApplicationsListInteractions(
  view: ReturnType<typeof useApplicationsView>,
  model: ReturnType<typeof useApplicationsList> &
    ReturnType<typeof applicationCounts>,
  state: ReturnType<typeof useApplicationsSelection> &
    ReturnType<typeof useApplicationsSelectionEffects>,
  setStatus: ReturnType<typeof useSetStatus>,
) {
  const { filter, prefs } = view;
  const { list, groupId } = model;
  const { setActiveId, listSheet, latest, selection, toggle } = state;
  const [moving, setMoving] = useState(false);
  const selectedCount = countSelected(selection, list.total);
  const selecting = isSelecting(selection);
  const showColumns = prefs.columns;
  const {
    showQuickNoReply,
    showBulkMarkNoReply,
    showBulkArchive,
    showBulkMove,
  } = applicationSelectionActions({
    filter,
    selecting,
    groupId,
    selectedCount,
    selection,
    list,
  });

  const {
    handleActivate,
    handleQuickMarkNoReply,
    handleListRetry,
    handleListLoadMore,
  } = useApplicationRowActions({
    setActiveId,
    listSheet,
    latest,
    setMoving,
    setStatus,
  });
  const { renderSkeletonRow, renderRow } = useApplicationRowRenderers({
    showColumns,
    prefs,
    handleActivate,
    showQuickNoReply,
    handleQuickMarkNoReply,
    toggle,
    moving,
  });

  return {
    selectionActions: {
      selectedCount,
      selecting,
      moving,
      setMoving,
      showBulkMarkNoReply,
      showBulkArchive,
      showBulkMove,
    },
    rows: {
      handleActivate,
      handleListRetry,
      handleListLoadMore,
      renderSkeletonRow,
      renderRow,
      showColumns,
      showQuickNoReply,
    },
  };
}

function applicationSelectionActions({
  filter,
  selecting,
  groupId,
  selectedCount,
  selection,
  list,
}: {
  filter: FilterState;
  selecting: boolean;
  groupId: string | null;
  selectedCount: number;
  selection: ListSelection;
  list: ReturnType<typeof useApplicationsList>["list"];
}) {
  const showQuickNoReply =
    filter.quietForDays !== null && !filter.archived && !selecting;
  const showBulkArchive =
    !filter.archived &&
    (groupId === "not_sent" ||
      groupId === "closed" ||
      filter.statuses.length === 0);
  const showBulkMarkNoReply =
    !filter.archived && (filter.quietForDays !== null || groupId === "applied");
  // Apply-owned rows cannot move. An all-pages selection can also include
  // hiring stages beyond the currently loaded rows.
  const showBulkMove =
    !filter.archived &&
    selectedCount > 0 &&
    (selection.all && list.nextCursor !== null
      ? !["applying", "ready", "needs_you", "not_sent"].includes(groupId ?? "")
      : list.rows.some(
          (row) =>
            isSelected(selection, row.id) &&
            row.status !== "applying" &&
            row.status !== "not_sent",
        ));

  return {
    showQuickNoReply,
    showBulkMarkNoReply,
    showBulkArchive,
    showBulkMove,
  };
}
