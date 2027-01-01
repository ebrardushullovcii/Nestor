import { useState } from "react";
import type { useToast } from "@renderer/components/ui/toast";
import type { useTrackerChangeToast } from "../../application-detail/application-detail";
import { applicationSavedViews } from "./application-list-commands";
import { NO_FILTER, type FilterState } from "./application-list-filter";
import type { useApplicationsSideReads } from "../use-application-side-reads";
import type { useApplicationsView } from "./application-view-preferences";

function viewKey(filter: FilterState) {
  return JSON.stringify({
    sort: filter.sort,
    statuses: [...filter.statuses].sort(),
    activity: filter.activity ?? null,
    company: filter.company,
    text: filter.text,
    tag: filter.tag,
    due: filter.due,
    quietForDays: filter.quietForDays,
    archived: filter.archived,
  });
}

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
  const { loadSide, views } = section;
  const [naming, setNaming] = useState<string | null>(null);
  const { applyView, saveView } = applicationSavedViews({
    ...feedback,
    query,
    setNaming,
    loadSide,
    prefs,
    setPrefs,
    setFilter,
  });
  const key = viewKey(query);
  const showSentCount = key === viewKey({ ...NO_FILTER, sort: query.sort });
  const activeView = views.find(
    (item) => viewKey({ ...item.filter, sort: item.sort }) === key,
  );
  const singleView = views.length === 1 ? (views[0] ?? null) : null;
  return {
    applyView,
    saveView,
    naming,
    setNaming,
    singleView,
    views,
    activeView,
    showSentCount,
  };
}
