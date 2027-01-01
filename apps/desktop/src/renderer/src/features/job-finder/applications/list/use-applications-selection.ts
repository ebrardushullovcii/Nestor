import { useRef, useState } from "react";
import { useDetailSheet, NO_SELECTION, type ListSelection } from "../../lists";

import { type FilterState } from "./application-list-filter";

import type { useApplicationsList } from "./use-applications-list";

import {
  type ApplicationsSelectionSnapshot,
  useApplicationsAssistantView,
  useApplicationsAssistantContext,
} from "../applications-assistant";
import {
  useLinkedApplication,
  useApplicationFilterSelection,
} from "../use-linked-application";

import { useApplicationsListKeys } from "./use-applications-list-keys";

import type { useApplicationsView } from "./application-view-preferences";

export function useApplicationsSelection(searchParams: URLSearchParams) {
  const linked = Number(searchParams.get("jobId") ?? "");
  const hasLinkedJob = Number.isInteger(linked) && linked > 0;
  const [activeId, setActiveId] = useState<number | null>(() =>
    hasLinkedJob ? linked : null,
  );
  // On the board, details open only when a card is clicked.
  const [sheetOpen, setSheetOpen] = useState(false);
  // The list view's details, stacked beside a docked assistant, open as a
  // sheet over the list (the board has its own sheet above).
  const listSheet = useDetailSheet();
  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);

  return {
    linked,
    hasLinkedJob,
    activeId,
    setActiveId,
    sheetOpen,
    setSheetOpen,
    listSheet,
    selection,
    setSelection,
  };
}

export function useApplicationsSelectionEffects(
  state: ReturnType<typeof useApplicationsSelection>,
  view: ReturnType<typeof useApplicationsView>,
  model: ReturnType<typeof useApplicationsList>,
  route: { searchParams: URLSearchParams; navigationKey: string },
) {
  const { searchParams, navigationKey } = route;
  const {
    linked,
    hasLinkedJob,
    activeId,
    setActiveId,
    setSheetOpen,
    listSheet,
    selection,
    setSelection,
  } = state;
  const { prefs, setPrefs, setFilter } = view;
  const { list, query } = model;
  // A linked application keeps its selected row when its view finishes loading.
  const linkedFilter = useRef<FilterState | null>(null);
  const latest = useRef<ApplicationsSelectionSnapshot>({
    selection,
    activeId,
    query,
    list,
  });
  latest.current = { selection, activeId, query, list };
  useLinkedApplication({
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
  });

  // Commit the first rows with their active application so the cold visit
  // never paints an intermediate "Pick an application" frame or delays
  // `get_application` until a passive effect after mount.
  if (
    activeId === null &&
    !hasLinkedJob &&
    !list.loading &&
    !list.error &&
    list.filter === query &&
    list.rows[0]
  ) {
    setActiveId(list.rows[0].id);
  }

  useApplicationFilterSelection({
    setSelection,
    query,
    list,
    activeId,
    setActiveId,
    setSheetOpen,
    linkedFilter,
  });

  useApplicationsAssistantView({
    searchParams,
    navigationKey,
    query,
    prefs,
    setSelection,
    linked,
    linkedFilter,
    setFilter,
    setPrefs,
  });

  useApplicationsAssistantContext({ latest });

  const { toggle, listKeys, target } = useApplicationsListKeys({
    latest,
    setSelection,
    list,
    activeId,
    setActiveId,
  });

  return { latest, toggle, listKeys, target };
}
