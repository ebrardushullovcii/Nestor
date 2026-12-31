import { useReadingLayout } from "../resume/use-reading-layout";
import { useShortlistFilters } from "./use-shortlist-lists";
import { type ShortlistedRow } from "@nestor/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDetailSheet } from "../../lists";
import { useShortlistTab, type Tab } from "./use-shortlist-tab";
import { linkedJobOrder } from "../../lists/linked-job-order";

export function useShortlistQueue() {
  const { route, filters, tab, chooseTab } = useShortlistFilters();
  const { text, companyFilter, shortlistStatus, filtered, sort } = filters;
  const [linkedRow, setLinkedRow] = useState<{ id: number; stage: Tab } | null>(
    null,
  );
  // The paper needs its width: beside a narrowed list where the split can
  // give it complete lines at a readable scale, and as a sheet over the list
  // where it cannot (1024 wide, or beside the docked assistant).
  const reading = useReadingLayout();
  const sheet = useDetailSheet({ always: reading.sheet });
  // Approve (A) on the open draft keeps it open and its row settled in place
  // ("Approved ✓") until the person opens another row or tab, so J moves to
  // the real next row instead of the list re-picking one under them.
  const [settled, setSettled] = useState<{
    row: ShortlistedRow;
    stage: Tab;
    /** Where the row stood: before this row id, or at this index. */
    beforeId: number | null;
    index: number;
  } | null>(null);
  const options = {
    tab,
    text,
    company: companyFilter,
    sort,
    shortlistStatus,
    linkedRow,
    settled: settled ? { id: settled.row.id, stage: settled.stage } : null,
    close: sheet.close,
  };
  const tabs = {
    shortlisted: useShortlistTab("shortlisted", options),
    resume: useShortlistTab("resume", options),
  };
  const {
    list: storeList,
    filter,
    activeId,
    setActiveId,
    selection,
    setSelection,
    scroll,
    waiting,
  } = tabs[tab];
  const linkedId = !filtered && linkedRow?.stage === tab ? linkedRow.id : null;
  const { rows: orderedRows, pinned: pinnedLink } = useMemo(
    () =>
      linkedJobOrder(
        storeList.rows,
        linkedId,
        sort,
        storeList.nextCursor !== null,
      ),
    [storeList.rows, linkedId, sort, storeList.nextCursor],
  );
  const settledHere = settled?.stage === tab ? settled : null;
  const settledRows = useMemo(() => {
    if (
      !settledHere ||
      orderedRows.some((row) => row.id === settledHere.row.id)
    )
      return orderedRows;
    const rows = [...orderedRows];
    const at =
      settledHere.beforeId === null
        ? -1
        : rows.findIndex((row) => row.id === settledHere.beforeId);
    rows.splice(
      at >= 0 ? at : Math.min(settledHere.index, rows.length),
      0,
      settledHere.row,
    );
    return rows;
  }, [settledHere, orderedRows]);
  const list =
    settledRows === storeList.rows
      ? storeList
      : { ...storeList, rows: settledRows };
  // Leaving the settled row (another row, another tab, a new filter) lets
  // the list catch up with the store.
  useEffect(() => {
    if (settled && (settled.stage !== tab || activeId !== settled.row.id))
      setSettled(null);
  }, [settled, tab, activeId]);
  const { getScroller } = reading;
  const setTab = useCallback(
    (next: Tab) => {
      if (tab === next) return;
      const node = getScroller();
      if (node && !waiting) scroll.current = node.scrollTop;
      chooseTab(next);
    },
    [getScroller, scroll, tab, waiting],
  );
  // ListPane reveals newly active rows. Restore the person's own viewport
  // afterwards, even if they scrolled well away from the open resume.
  useEffect(() => {
    const node = getScroller();
    if (node && !waiting) node.scrollTop = scroll.current;
  }, [getScroller, scroll, waiting]);
  useEffect(() => {
    if (filtered) setLinkedRow(null);
  }, [filtered]);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  // Keep the resume in front when the window narrows. Opening Assistant
  // should leave the chat visible until the person opens a row again.
  const readingWas = useRef<boolean | null>(null);
  const { setOpen: setSheetOpen } = sheet;
  useEffect(() => {
    if (!reading.measured) return;
    const was = readingWas.current;
    readingWas.current = reading.sheet;
    if (
      was === false &&
      reading.sheet &&
      activeIdRef.current !== null &&
      document.documentElement.dataset.assistantSidebar !== "docked"
    )
      setSheetOpen(true);
  }, [reading.measured, reading.sheet, setSheetOpen]);

  return {
    route,
    filters,
    rows: {
      list,
      filter,
      activeId,
      activeIdRef,
      setActiveId,
      selection,
      setSelection,
      linkedId,
      pinnedLink,
      settledHere,
      setSettled,
      setLinkedRow,
    },
    layout: { reading, sheet, getScroller, setSheetOpen },
    stages: { tab, tabs, setTab },
  };
}

export type ShortlistQueue = ReturnType<typeof useShortlistQueue>;
