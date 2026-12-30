import { useRef } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useToast } from "@renderer/components/ui/toast";
import { LockedScreenLayout } from "../shared/locked-screen-layout";
import {
  useSetArchived,
  useSetStatus,
  useTrackerChangeToast,
} from "../application-detail/application-detail";
import { useLockedFrameUnscrolled } from "./use-locked-frame-unscrolled";

import { useApplicationsSideReads } from "./use-application-side-reads";
import {
  useApplicationsList,
  applicationCounts,
} from "./use-applications-list";

import {
  applicationExport,
  useCompanyFilter,
} from "./application-list-commands";

import { useApplicationsReplyTracking } from "./use-applications-reply-tracking";
import {
  useFirstApplicationStep,
  applicationListDetails,
} from "./application-list-details";

import { ApplicationsBoardView } from "./applications-board-view";

import { ApplicationsHeader } from "./applications-header";
import { ApplicationsListView } from "./applications-list-view";
import {
  useApplicationsView,
  useSaveApplicationsPreferences,
} from "./application-view-preferences";
import {
  useApplicationsSelection,
  useApplicationsSelectionEffects,
} from "./use-applications-selection";
import { useApplicationsListInteractions } from "./use-applications-list-interactions";
import {
  useApplicationsFilters,
  useSavedApplicationViews,
} from "./use-applications-filters";

/** Applications in the list or board, with the same details beside either view. */
export function ApplicationsScreen() {
  const { showToast } = useToast();
  const navigate = useNavigate();
  const setStatus = useSetStatus();
  const setArchived = useSetArchived();
  const showChange = useTrackerChangeToast();
  const view = useApplicationsView();
  const [searchParams] = useSearchParams();
  const { key: navigationKey } = useLocation();
  const selection = useApplicationsSelection(searchParams);
  const model = useApplicationsList({ filter: view.filter });
  const archivedCount = model.list.archivedCount ?? 0;

  useSaveApplicationsPreferences(view.prefs);
  const headerRef = useRef<HTMLDivElement>(null);
  useLockedFrameUnscrolled(headerRef);
  const side = useApplicationsSideReads(model.list);
  const selectionEffects = useApplicationsSelectionEffects(
    selection,
    view,
    model,
    { searchParams, navigationKey },
  );
  const saved = useSavedApplicationViews(view, model.query, side, {
    showChange,
    showToast,
  });
  const counts = applicationCounts({ list: model.list, archivedCount });
  const replies = useApplicationsReplyTracking({
    hasSentApplications: counts.hasSentApplications,
    searchParams,
    navigationKey,
  });
  const firstStep = useFirstApplicationStep(
    model.list.countsKnown && counts.total === 0,
  );
  const selectionState = { ...selection, ...selectionEffects };
  const list = { ...model, ...counts, archivedCount };
  const interactions = useApplicationsListInteractions(
    view,
    list,
    selectionState,
    setStatus,
  );
  const { toolbar, filters } = useApplicationsFilters(
    view,
    list,
    { ...side, ...saved },
    interactions.visibleGroups,
  );
  const { handleFilterCompany } = useCompanyFilter({
    setFilter: view.setFilter,
  });
  const details = applicationListDetails({
    ...selection,
    list: model.list,
    firstStep,
    navigate,
    handleFilterCompany,
  });
  const { exportCsv } = applicationExport({ query: model.query, showToast });
  const board = view.prefs.layout === "board";

  return (
    <LockedScreenLayout
      contentClassName={
        board ? "split:overflow-hidden" : "flex flex-col overflow-hidden"
      }
      lockContentHeight
      lockStacked={!board}
      // The board's columns get 8px clear of the toolbar; the list keeps its height.
      topClassName={board ? "pb-2" : "pb-1.5"}
      topContent={
        <ApplicationsHeader
          view={view}
          replies={replies}
          selectionState={selectionState}
          rows={interactions.rows}
          counts={{ ...counts, dueCount: side.dueCount }}
          headerRef={headerRef}
          filters={filters}
          exportCsv={exportCsv}
        />
      }
    >
      {board ? (
        <ApplicationsBoardView
          query={model.query}
          prefs={view.prefs}
          selection={selection.selection}
          sheetOpen={selection.sheetOpen}
          activeId={selection.activeId}
          counts={counts.counts}
          list={model.list}
          emptyApplications={details.emptyApplications}
          setActiveId={selection.setActiveId}
          setSheetOpen={selection.setSheetOpen}
          detail={details.detail}
        />
      ) : (
        <ApplicationsListView
          view={view}
          selectionState={selectionState}
          model={list}
          interactions={interactions}
          tracker={{ setArchived, setStatus }}
          details={details}
          toolbar={toolbar}
        />
      )}
    </LockedScreenLayout>
  );
}
