import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useEffect,
  useRef,
} from "react";
import { matchesAssistantListView } from "@nestor/contracts";

import {
  type useDetailSheet,
  clearSelected,
  type ListSelection,
} from "../lists";

import type { ApplicationsSelectionSnapshot } from "./applications-assistant";
import { type FilterState, NO_FILTER } from "./list/application-list-filter";
import type { Prefs } from "./list/application-view-preferences";

import type { useApplicationsList } from "./list/use-applications-list";

export function useLinkedApplication({
  searchParams,
  hasLinkedJob,
  setActiveId,
  linked,
  setSheetOpen,
  listSheet,
  latest,
  linkedFilter,
  setFilter,
  setPrefs,
  navigationKey,
}: {
  searchParams: URLSearchParams;
  hasLinkedJob: boolean;
  setActiveId: (id: number | null) => void;
  linked: number;
  setSheetOpen: (open: boolean) => void;
  listSheet: ReturnType<typeof useDetailSheet>;
  latest: RefObject<ApplicationsSelectionSnapshot>;
  linkedFilter: RefObject<FilterState | null>;
  setFilter: Dispatch<SetStateAction<FilterState>>;
  setPrefs: Dispatch<SetStateAction<Prefs>>;
  navigationKey: string;
}) {
  // `?jobId=` opens that application, for links from Home, Needs you, Schedule and the Assistant.
  const hasAssistantView = Boolean(searchParams.get("applications"));
  useEffect(() => {
    if (!hasLinkedJob) return;
    setActiveId(linked);
    setSheetOpen(true);
    listSheet.openIfStacked();
    if (hasAssistantView) return;
    let cancelled = false;
    void window.nestor.tracker
      .run("get_application", { jobId: linked })
      .then((target) => {
        if (cancelled || !target) return;
        const current = latest.current.query;
        const inLoadedList = latest.current.list.rows.some(
          (row) => row.id === linked,
        );
        if (target.row.archivedAt !== null) {
          const next: FilterState = { ...NO_FILTER, archived: true };
          if (!matchesAssistantListView(current, next)) {
            linkedFilter.current = next;
            setFilter(next);
          }
          setPrefs((p) =>
            p.layout === "board" ? { ...p, layout: "list" } : p,
          );
          return;
        }
        const isNarrowed =
          current.archived ||
          current.statuses.length > 0 ||
          Boolean(current.text.trim()) ||
          current.tag !== null ||
          current.company !== null ||
          current.due ||
          current.activity !== null ||
          current.quietForDays !== null;
        if (isNarrowed && !inLoadedList) {
          linkedFilter.current = NO_FILTER;
          setFilter(NO_FILTER);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [
    hasLinkedJob,
    hasAssistantView,
    linked,
    navigationKey,
    listSheet.openIfStacked,
  ]);
}

export function useApplicationFilterSelection({
  setSelection,
  query,
  list,
  activeId,
  setActiveId,
  setSheetOpen,
  linkedFilter,
}: {
  setSelection: Dispatch<SetStateAction<ListSelection>>;
  query: FilterState;
  list: ReturnType<typeof useApplicationsList>["list"];
  activeId: number | null;
  setActiveId: (id: number | null) => void;
  setSheetOpen: (open: boolean) => void;
  linkedFilter: RefObject<FilterState | null>;
}) {
  useEffect(() => setSelection(clearSelected), [query]);
  const previousFilter = useRef(query);
  useEffect(() => {
    if (list.loading || list.error || list.filter !== query) return;
    const changedFilter =
      previousFilter.current !== query &&
      linkedFilter.current !== query &&
      !matchesAssistantListView(previousFilter.current, {
        ...query,
        sort: previousFilter.current.sort,
      });
    if (
      activeId === null ||
      (changedFilter && !list.rows.some((row) => row.id === activeId))
    ) {
      setActiveId(list.rows[0]?.id ?? null);
      if (changedFilter) setSheetOpen(false);
    }
    previousFilter.current = query;
  }, [activeId, list.loading, list.error, list.filter, list.rows, query]);
}
