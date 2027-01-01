import type { ReactNode } from "react";
import { type TrackerStatusCounts } from "@nestor/contracts";
import { ListReadError, type ListSelection } from "../../lists";
import { BoardDetailSheet } from "../../application-detail/board-detail-sheet";
import { ApplicationsBoard } from "./applications-board";
import { BoardOverflowCue } from "./board-overflow-cue";
import type { FilterState } from "../list/application-list-filter";
import type { Prefs } from "../list/application-view-preferences";
import type { useApplicationsList } from "../list/use-applications-list";

export function ApplicationsBoardView({
  query,
  prefs,
  selection,
  sheetOpen,
  activeId,
  counts,
  list,
  emptyApplications,
  setActiveId,
  setSheetOpen,
  detail,
}: {
  query: FilterState;
  prefs: Prefs;
  selection: ListSelection;
  sheetOpen: boolean;
  activeId: number | null;
  counts: TrackerStatusCounts;
  list: ReturnType<typeof useApplicationsList>["list"];
  emptyApplications: ReactNode;
  setActiveId: (id: number | null) => void;
  setSheetOpen: (open: boolean) => void;
  detail: ReactNode;
}) {
  return (
    <div
      className="relative flex min-h-0 flex-1 split:h-full"
      data-application-list-state={JSON.stringify({
        ...query,
        layout: prefs.layout,
        selectedIds: [...selection.ids],
        all: selection.all,
      })}
    >
      <ApplicationsBoard
        activeId={sheetOpen ? activeId : null}
        counts={counts}
        empty={
          list.error ? (
            <ListReadError
              error={list.error}
              onRetry={() => void list.refresh()}
              what="Applications"
            />
          ) : list.countsKnown ? (
            emptyApplications
          ) : (
            <span role="status">Loading applications…</span>
          )
        }
        filter={query}
        onActivate={(id) => {
          setActiveId(id);
          setSheetOpen(true);
        }}
        sheetOpen={sheetOpen && activeId !== null}
      />
      {sheetOpen && activeId !== null ? null : <BoardOverflowCue />}
      {sheetOpen && activeId !== null ? (
        <BoardDetailSheet onClose={() => setSheetOpen(false)}>
          {detail}
        </BoardDetailSheet>
      ) : null}
    </div>
  );
}
