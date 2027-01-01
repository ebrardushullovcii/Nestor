import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
} from "react";
import { type TrackerSelectionInput } from "@nestor/contracts";

import {
  NO_SELECTION,
  stepSelectAll,
  toggleSelection,
  useListKeys,
  type ListKeys,
  type ListSelection,
} from "../../lists";
import type { ApplicationsSelectionSnapshot } from "../applications-assistant";
import type { useApplicationsList } from "./use-applications-list";
import { FILTER_ID } from "./application-view-preferences";

// The board has independent, paged columns. Its arrow keys must not
// change the open card or select rows in the hidden list.
export function ListShortcuts(props: ListKeys) {
  useListKeys(props);
  return null;
}

export function useApplicationsListKeys({
  latest,
  setSelection,
  list,
  activeId,
  setActiveId,
}: {
  latest: RefObject<ApplicationsSelectionSnapshot>;
  setSelection: Dispatch<SetStateAction<ListSelection>>;
  list: ReturnType<typeof useApplicationsList>["list"];
  activeId: number | null;
  setActiveId: (id: number | null) => void;
}) {
  /** The ticked applications on screen, or the open one. */
  const target = useCallback((): TrackerSelectionInput | null => {
    const { selection, activeId, query } = latest.current;
    if (selection.all) {
      const filter = {
        statuses: query.statuses,
        tag: query.tag,
        company: query.company,
        text: query.text,
        due: query.due,
        activity: query.activity,
        quietForDays: query.quietForDays,
        archived: query.archived,
      };
      return { filter, except: [...selection.ids] };
    }
    if (selection.ids.size) return { ids: [...selection.ids] };
    return activeId === null ? null : { ids: [activeId] };
  }, []);

  const toggle = useCallback(
    (id: number, shiftKey: boolean) =>
      setSelection((current) =>
        toggleSelection(current, id, shiftKey, latest.current.list.rows),
      ),
    [],
  );

  const listKeys: ListKeys = {
    rows: list.rows,
    activeId,
    setActiveId,
    toggle,
    selectAll: () =>
      setSelection((current) =>
        stepSelectAll(
          current,
          latest.current.list.rows,
          latest.current.list.nextCursor === null &&
            !latest.current.list.totalCapped &&
            latest.current.list.rows.length >= latest.current.list.total,
        ),
      ),
    clearSelection: () => setSelection(NO_SELECTION),
    loadMore: () => void list.loadMore(),
    filterSelector: `#${FILTER_ID}`,
  };

  return { toggle, listKeys, target };
}
