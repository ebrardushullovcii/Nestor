import { type TriageStage } from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { NO_SELECTION, clearSelected, type ListSelection } from "../../lists";
import type {
  useFindFloor,
  useFindPreferences,
  useSourceView,
} from "./use-find-preferences";
import type { useFindRoute } from "../use-find-route";

export function useFindSelection(input: {
  route: ReturnType<typeof useFindRoute>;
  scope: ReturnType<typeof useSourceView>;
}) {
  const { searchParams } = input.route;
  const { scoped, stage, review, dateFiltered, text } = input.scope;

  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
  // Restored review scopes can exclude the job last open in normal Found.
  // Resolve the first matching job before offering a single-job re-score.
  const [activeId, setActiveId] = useState<number | null>(null);
  // Another filter in the same tab keeps the open job drawn beside the rows
  // still shown; the new list's first job opens once its rows arrive.
  const [openFirst, setOpenFirst] = useState(false);
  // Stacked (beside a docked assistant on a narrow window), the details
  // open as a sheet over the list when the person opens a row.
  const [sheetOpen, setSheetOpen] = useState(false);
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  // `?job=<id>`, or its `?jobId=<id>` alias used by other screens' links.
  const linkedJob = scoped
    ? 0
    : Number(searchParams.get("job") ?? searchParams.get("jobId") ?? "");
  const [linkedRow, setLinkedRow] = useState<{
    id: number;
    stage: TriageStage;
  } | null>(null);
  const firstJobId =
    linkedRow?.stage === stage && !text && !review && !dateFiltered
      ? linkedRow.id
      : null;
  return {
    selection,
    setSelection,
    activeId,
    setActiveId,
    openFirst,
    setOpenFirst,
    sheetOpen,
    setSheetOpen,
    closeSheet,
    linkedJob,
    setLinkedRow,
    firstJobId,
  };
}

export function useSelectionScope(input: {
  preferences: ReturnType<typeof useFindPreferences>;
  scope: ReturnType<typeof useSourceView>;
  fit: ReturnType<typeof useFindFloor>;
  selection: ReturnType<typeof useFindSelection>;
}) {
  const { companyFilter } = input.preferences;
  const { sourceKey, stage, review, posted, searchId, text } = input.scope;
  const { floor } = input.fit;
  const {
    setSelection,
    setActiveId,
    setOpenFirst,
    setSheetOpen,
    setLinkedRow,
    firstJobId,
  } = input.selection;

  // A new list starts with nothing ticked (still in select mode, if it was)
  // and its first job open. Another filter, date or text in the same tab
  // keeps the open job drawn while the rows still shown are replaced, so
  // the details never blank for a frame; the first new row opens with them.
  const listScope = useRef<string | null>(null);
  useEffect(() => {
    setSelection(clearSelected);
    const pinned = review ? null : firstJobId;
    const scope = JSON.stringify([
      stage,
      review ?? null,
      sourceKey,
      firstJobId,
    ]);
    const sameList = listScope.current === scope;
    listScope.current = scope;
    if (firstJobId === null) setLinkedRow(null);
    setSheetOpen(pinned !== null);
    if (sameList && !review && pinned === null) {
      setOpenFirst(true);
      return;
    }
    setOpenFirst(false);
    setActiveId(pinned);
  }, [
    stage,
    text,
    companyFilter,
    floor,
    review,
    sourceKey,
    posted,
    searchId,
    firstJobId,
  ]);
}
