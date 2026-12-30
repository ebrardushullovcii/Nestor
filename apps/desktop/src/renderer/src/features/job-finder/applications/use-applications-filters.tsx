import { useState } from "react";
import type { useToast } from "@renderer/components/ui/toast";
import type { useTrackerChangeToast } from "../application-detail/application-detail";

import { type FilterState } from "./application-list-filter";

import type { useApplicationsSideReads } from "./use-application-side-reads";
import type {
  useApplicationsList,
  applicationCounts,
} from "./use-applications-list";

import { applicationSavedViews } from "./application-list-commands";

import { applicationSearchInput } from "./application-search-input";
import {
  useApplicationStageFilters,
  applicationStageFilterBar,
} from "./application-stage-filters";
import { applicationFilterTools } from "./application-filter-tools";

import { ApplicationsListToolbar } from "./applications-list-toolbar";

import type { useApplicationsView } from "./application-view-preferences";
import type { useApplicationsListInteractions } from "./use-applications-list-interactions";
type ApplicationsFilterModel = ReturnType<typeof useApplicationsList> &
  ReturnType<typeof applicationCounts> & { archivedCount: number };

export function useSavedApplicationViews(
  view: ReturnType<typeof useApplicationsView>,
  query: FilterState,
  section: ReturnType<typeof useApplicationsSideReads>,
  feedback: {
    showChange: ReturnType<typeof useTrackerChangeToast>;
    showToast: ReturnType<typeof useToast>["showToast"];
  },
) {
  const { prefs, setPrefs, setFilter } = view;
  const { showChange, showToast } = feedback;
  const { loadSide, views } = section;
  const [naming, setNaming] = useState<string | null>(null);
  const { applyView, saveView } = applicationSavedViews({
    query,
    showChange,
    setNaming,
    loadSide,
    showToast,
    prefs,
    setPrefs,
    setFilter,
  });

  const singleView = views.length === 1 ? (views[0] ?? null) : null;
  return { applyView, saveView, naming, setNaming, singleView, views };
}

export function useApplicationsFilters(
  view: ReturnType<typeof useApplicationsView>,
  model: ApplicationsFilterModel,
  chrome: ReturnType<typeof useApplicationsSideReads> &
    ReturnType<typeof useSavedApplicationViews>,
  visibleGroups: ReturnType<
    typeof useApplicationsListInteractions
  >["visibleGroups"],
) {
  const { prefs, setPrefs, filter, setFilter } = view;
  const { list, groupId, counts, stageCounts, archivedCount, total } = model;
  const { activityCounts, naming } = chrome;
  const { searchInput } = applicationSearchInput({ setFilter, filter });
  const stages = useApplicationStageFilters({
    activityCounts,
    prefs,
    filter,
    groupId,
    setFilter,
  });
  const { filterTools } = applicationFilterTools(
    view,
    stages,
    { counts, countsKnown: list.countsKnown, archivedCount, total },
    chrome,
  );
  const { filters } = applicationStageFilterBar({
    prefs,
    archivedCount,
    total,
    filter,
    list,
    setFilter,
    searchInput,
    groupId,
    ...stages,
    visibleGroups,
    stageCounts,
    filterTools,
  });

  const toolbar = (
    <ApplicationsListToolbar
      naming={naming}
      searchInput={searchInput}
      prefs={prefs}
      setPrefs={setPrefs}
      setFilter={setFilter}
      filter={filter}
      filterTools={filterTools}
    />
  );
  return { toolbar, filters };
}
