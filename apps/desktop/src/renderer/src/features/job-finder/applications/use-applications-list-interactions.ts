import { useState } from "react";
import { countSelected, isSelecting } from "../lists";
import type { useSetStatus } from "../application-detail/application-detail";

import type {
  useApplicationsList,
  applicationCounts,
} from "./use-applications-list";

import { applicationSelectionActions } from "./application-selection-actions";
import {
  useApplicationRowActions,
  useApplicationRowRenderers,
} from "./use-application-row-renderers";

import type { useApplicationsView } from "./application-view-preferences";
import type {
  useApplicationsSelection,
  useApplicationsSelectionEffects,
} from "./use-applications-selection";

export function useApplicationsListInteractions(
  view: ReturnType<typeof useApplicationsView>,
  model: ReturnType<typeof useApplicationsList> &
    ReturnType<typeof applicationCounts>,
  state: ReturnType<typeof useApplicationsSelection> &
    ReturnType<typeof useApplicationsSelectionEffects>,
  setStatus: ReturnType<typeof useSetStatus>,
) {
  const { filter, prefs } = view;
  const { list, groupId, stageCounts } = model;
  const { setActiveId, listSheet, latest, selection, toggle } = state;
  const [moving, setMoving] = useState(false);
  const selectedCount = countSelected(selection, list.total);
  const selecting = isSelecting(selection);
  const showColumns = prefs.columns;
  const {
    showQuickNoReply,
    visibleGroups,
    showBulkMarkNoReply,
    showBulkArchive,
    showBulkMove,
  } = applicationSelectionActions({
    stageCounts,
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
    visibleGroups,
  };
}
