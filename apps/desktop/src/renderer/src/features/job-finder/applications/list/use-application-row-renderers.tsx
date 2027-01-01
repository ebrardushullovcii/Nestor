import { type RefObject, useCallback } from "react";
import { type TrackerRow } from "@nestor/contracts";

import { type useDetailSheet, type ListRowState } from "../../lists";

import type { useSetStatus } from "../../application-detail/application-detail";
import type { ApplicationsSelectionSnapshot } from "../applications-assistant";
import type { Column, Prefs } from "./application-view-preferences";

import { ApplicationRowSkeleton } from "./application-row-columns";
import { ApplicationRow } from "./application-row";

export function useApplicationRowActions({
  setActiveId,
  listSheet,
  latest,
  setMoving,
  setStatus,
}: {
  setActiveId: (id: number | null) => void;
  listSheet: ReturnType<typeof useDetailSheet>;
  latest: RefObject<ApplicationsSelectionSnapshot>;
  setMoving: (moving: boolean) => void;
  setStatus: ReturnType<typeof useSetStatus>;
}) {
  const handleActivate = useCallback(
    (id: number) => {
      setActiveId(id);
      listSheet.openIfStacked();
    },
    [listSheet.openIfStacked],
  );
  const handleListRetry = useCallback(() => {
    void latest.current.list.refresh();
  }, []);
  const handleListLoadMore = useCallback(() => {
    void latest.current.list.loadMore();
  }, []);
  const handleQuickMarkNoReply = useCallback(
    (jobId: number) => {
      setMoving(true);
      void setStatus({ ids: [jobId] }, "no_reply").finally(() =>
        setMoving(false),
      );
    },
    [setStatus],
  );

  return {
    handleActivate,
    handleQuickMarkNoReply,
    handleListRetry,
    handleListLoadMore,
  };
}

export function useApplicationRowRenderers({
  showColumns,
  prefs,
  handleActivate,
  showQuickNoReply,
  handleQuickMarkNoReply,
  toggle,
  moving,
}: {
  showColumns: Column[];
  prefs: Prefs;
  handleActivate: (id: number) => void;
  showQuickNoReply: boolean;
  handleQuickMarkNoReply: (jobId: number) => void;
  toggle: (id: number, shiftKey: boolean) => void;
  moving: boolean;
}) {
  const renderSkeletonRow = useCallback(
    (index: number) => (
      <ApplicationRowSkeleton
        columns={showColumns}
        density={prefs.density}
        index={index}
      />
    ),
    [prefs.density, showColumns],
  );
  const renderRow = useCallback(
    (row: TrackerRow, state: ListRowState) => (
      <ApplicationRow
        {...state}
        columns={showColumns}
        density={prefs.density}
        onActivate={handleActivate}
        onQuickMarkNoReply={
          showQuickNoReply && row.status === "applied"
            ? handleQuickMarkNoReply
            : undefined
        }
        onToggle={toggle}
        quickActionBusy={moving}
        row={row}
      />
    ),
    [
      handleActivate,
      handleQuickMarkNoReply,
      moving,
      prefs.density,
      showColumns,
      showQuickNoReply,
      toggle,
    ],
  );

  return { renderSkeletonRow, renderRow };
}
