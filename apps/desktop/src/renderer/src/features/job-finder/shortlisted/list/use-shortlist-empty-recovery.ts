import type { useShortlistTab, Tab } from "./use-shortlist-tab";
import type { ShortlistStatus } from "@nestor/contracts";
import type { RefObject } from "react";
import type { ShortlistActionState } from "../shortlist-screen-model";
import type { Dispatch, SetStateAction } from "react";
import { useEffect, useRef, useState } from "react";
import { NO_SELECTION, besideList } from "../../lists";

interface ShortlistEmptyRecoveryInput {
  filter: ReturnType<typeof useShortlistTab>["filter"];
  filtered: boolean;
  list: ReturnType<typeof useShortlistTab>["list"];
  setShortlistStatus: (value: ShortlistStatus | undefined) => void;
  setText: Dispatch<SetStateAction<string>>;
  setSelection: ReturnType<typeof useShortlistTab>["setSelection"];
  setSheetOpen: (value: boolean) => void;
  tab: Tab;
  latest: RefObject<ShortlistActionState>;
  activeId: number | null;
}

export function useShortlistEmptyRecovery({
  filter,
  filtered,
  list,
  setShortlistStatus,
  setText,
  setSelection,
  setSheetOpen,
  tab,
  latest,
  activeId,
}: ShortlistEmptyRecoveryInput) {
  // Approval, restore, retry and Apply can all move the last match. Only
  // clear a filter that actually contained rows before the change. A new
  // search or a link with no matches must keep the scope the person chose.
  const listKey = JSON.stringify(filter);
  const populatedFilter = useRef<string | null>(null);
  useEffect(() => {
    if (!filtered || list.loading) {
      populatedFilter.current = null;
      return;
    }
    if (list.error) return;
    if (list.rows.length > 0) {
      populatedFilter.current = listKey;
    } else if (
      list.nextCursor === null &&
      populatedFilter.current === listKey
    ) {
      populatedFilter.current = null;
      setShortlistStatus(undefined);
      setText("");
      setSelection(NO_SELECTION);
      setSheetOpen(false);
    }
  }, [
    filtered,
    listKey,
    list.loading,
    list.error,
    list.rows.length,
    list.nextCursor,
    setSheetOpen,
  ]);

  // The tab says some jobs are here but the list came back empty: the list
  // or the count is a moment behind (an approval just moved a job). Read
  // once more before saying "nothing here", instead of showing "No approved
  // resumes yet" under "Approved 2".
  const disagree =
    !list.loading &&
    !filtered &&
    list.rows.length === 0 &&
    list.nextCursor === null &&
    list.counts[tab] > 0;
  const rechecked = useRef<string | null>(null);
  const [rechecking, setRechecking] = useState(false);
  useEffect(() => {
    if (!disagree || rechecked.current === listKey) return;
    rechecked.current = listKey;
    setRechecking(true);
    void latest.current.list.refresh().finally(() => setRechecking(false));
  }, [disagree, listKey]);
  // This tab holds no job at all (not a filter's empty result, not a read
  // still under way): the list's empty state is the whole screen.
  const nothingInTab =
    !filtered &&
    !rechecking &&
    !disagree &&
    activeId === null &&
    besideList(list) === "empty";

  return { rechecking, nothingInTab };
}
