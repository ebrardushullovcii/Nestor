import { openRecordLabel } from "../shared/tools/assistant-context-capture";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { matchesAssistantListView } from "@nestor/contracts";
import { isSelected, type ListSelection } from "../lists";
import { useAssistantContextSource } from "../shared/tools/assistant-provider";
import { useAssistantTrackerView } from "../lists/use-assistant-list-view";
import type { FilterState } from "./list/application-list-filter";
import type { useApplicationsList } from "./list/use-applications-list";
import type { Prefs } from "./list/application-view-preferences";

export interface ApplicationsSelectionSnapshot {
  selection: ListSelection;
  activeId: number | null;
  query: FilterState;
  list: ReturnType<typeof useApplicationsList>["list"];
}

export function useApplicationsAssistantView({
  searchParams,
  navigationKey,
  query,
  prefs,
  setSelection,
  linked,
  linkedFilter,
  setFilter,
  setPrefs,
}: {
  searchParams: URLSearchParams;
  navigationKey: string;
  query: FilterState;
  prefs: Prefs;
  setSelection: Dispatch<SetStateAction<ListSelection>>;
  linked: number;
  linkedFilter: RefObject<FilterState | null>;
  setFilter: Dispatch<SetStateAction<FilterState>>;
  setPrefs: Dispatch<SetStateAction<Prefs>>;
}) {
  useAssistantTrackerView(searchParams.get("applications"), {
    requestId: navigationKey,
    current: { ...query, ...prefs },
    setSelection,
    applyView(view) {
      const next = {
        statuses: view.statuses ?? query.statuses,
        tag: view.tag === undefined ? query.tag : view.tag,
        company: view.company === undefined ? query.company : view.company,
        text: view.text ?? query.text,
        due: view.due ?? query.due,
        activity: view.activity ?? null,
        quietForDays:
          view.quietForDays === undefined
            ? query.quietForDays
            : view.quietForDays,
        archived: view.archived ?? query.archived,
        sort: view.sort ?? query.sort,
      };
      if (!matchesAssistantListView(query, next)) {
        if (Number.isInteger(linked) && linked > 0) linkedFilter.current = next;
        setFilter(next);
      }
      setPrefs((current) => {
        const nextLayout = view.archived
          ? "list"
          : (view.layout ?? current.layout);
        return {
          layout: nextLayout,
          density: view.density ?? current.density,
          columns: view.columns ?? current.columns,
        };
      });
    },
  });
}

export function useApplicationsAssistantContext({
  latest,
}: {
  latest: RefObject<ApplicationsSelectionSnapshot>;
}) {
  useAssistantContextSource("applications", () => {
    const { selection, activeId, query, list } = latest.current;
    const active = list.rows.find((row) => row.id === activeId);
    return {
      screen: "applications",
      focus:
        activeId === null
          ? null
          : {
              kind: "application",
              id: String(activeId),
              label: openRecordLabel(active),
            },
      list: {
        listKind: "applications",
        selectedIds: list.rows
          .filter((row) => isSelected(selection, row.id))
          .map((row) => String(row.id)),
        displayedIds: list.rows.map((row) => String(row.id)),
        filteredIds: [],
        totalFilteredCount: list.total,
        filterSummary: JSON.stringify({
          ...query,
          allSelected: selection.all,
          except: selection.all ? [...selection.ids] : [],
        }),
        campaignId: null,
      },
    };
  });
}
