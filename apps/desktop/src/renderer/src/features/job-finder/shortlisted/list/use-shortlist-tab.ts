import type {
  JobSort,
  ShortlistedPage,
  ShortlistedRow,
  ShortlistStatus,
} from "@nestor/contracts";
import { useLayoutEffect, useRef, useState } from "react";

import {
  clearSelected,
  NO_SELECTION,
  useStoreList,
  type ListSelection,
} from "../../lists";

export type Tab = "shortlisted" | "resume";
export type ShortlistedSort = Extract<JobSort, "best_fit" | "recent">;

/** Keep both page cursors in the mounted screen. Only the visible tab reads
 * the store. A change while away queues a refresh of its loaded rows. */
interface ShortlistTabOptions {
  tab: Tab;
  text: string;
  company?: string | null;
  sort: ShortlistedSort;
  shortlistStatus: ShortlistStatus | undefined;
  linkedRow: { id: number; stage: Tab } | null;
  /**
   * A row just approved with Approve (A) that stays open and in place
   * after the store drops it, until the person moves to another row.
   */
  settled?: { id: number; stage: Tab } | null;
  close: () => void;
}

export function useShortlistTab(stage: Tab, options: ShortlistTabOptions) {
  const { text, company, sort, linkedRow, close } = options;
  const settledId =
    options.settled?.stage === stage ? options.settled.id : null;
  const shown = stage === options.tab;
  const shortlistStatus = shown ? options.shortlistStatus : undefined;
  const filter = {
    stage,
    text,
    ...(company ? { company } : {}),
    ...(shortlistStatus ? { shortlistStatus } : {}),
  };
  const firstJobId =
    linkedRow?.stage === stage && !text && !company && !shortlistStatus
      ? linkedRow.id
      : null;
  const key = JSON.stringify([filter, sort, firstJobId]);
  const scroll = useRef(0);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [selection, setSelection] = useState<ListSelection>(NO_SELECTION);
  // A paused reader keeps its old page until a queued refresh finishes.
  // If this stage changed while away, don't offer actions on that page.
  const revision = useRef(0);
  const list = useStoreList<
    ShortlistedRow,
    ShortlistedPage["counts"],
    Pick<
      ShortlistedPage,
      | "readyResumeCount"
      | "readyAggressiveResumeCount"
      | "statusCounts"
      | "resumeRetryCounts"
      | "bulkApplyReadyCount"
      | "bulkApplyReadyWithoutEmployerBlockersCount"
      | "employerNeedsYouBlockers"
    > & { revision: number }
  >({
    key,
    pauseUpdates: !shown,
    load: async ({ cursor, limit }) => {
      const started = revision.current;
      const page = await window.nestor.resumes.run("list_shortlisted", {
        ...filter,
        sort,
        ...(firstJobId ? { firstJobId } : {}),
        cursor,
        limit,
      });
      return { ...page, revision: started };
    },
    refreshOn: (change) => {
      if (!shown && change.stages.includes(stage)) revision.current++;
      return (
        change.cause === "settings" ||
        change.stages.includes("shortlisted") ||
        change.stages.includes("resume")
      );
    },
  });

  useLayoutEffect(() => {
    scroll.current = 0;
    setSelection(clearSelected);
  }, [key]);
  useLayoutEffect(() => {
    setActiveId(firstJobId);
  }, [text, company, shortlistStatus, firstJobId]);

  // A job can leave through this screen, the Assistant, or Apply. Drop
  // departed ticks and exceptions together with the rows they belonged to.
  const previous = useRef<readonly ShortlistedRow[]>([]);
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = list.rows;
    if (list.loading || list.error || before === list.rows) return;
    const rows = list.rows;
    const remaining = new Set(rows.map((row) => row.id));
    if (before.length) {
      const gone = new Set(
        before.filter((row) => !remaining.has(row.id)).map((row) => row.id),
      );
      if (gone.size)
        setSelection((current) => {
          const ids = new Set([...current.ids].filter((id) => !gone.has(id)));
          const emptied = current.all
            ? !list.totalCapped && ids.size >= list.total
            : current.ids.size > 0 && ids.size === 0;
          if (emptied) return NO_SELECTION;
          const anchor =
            current.anchor !== null && gone.has(current.anchor)
              ? null
              : current.anchor;
          if (ids.size === current.ids.size && anchor === current.anchor)
            return current;
          return { ...current, ids, anchor };
        });
    }
    if (activeId === null) {
      setActiveId(rows[0]?.id ?? null);
      return;
    }
    if (remaining.has(activeId) || activeId === settledId) return;
    const at = before.findIndex((row) => row.id === activeId);
    if (at < 0) return;
    const next =
      before.slice(at + 1).find((row) => remaining.has(row.id)) ??
      rows[Math.min(at, rows.length - 1)];
    setActiveId(next?.id ?? null);
    if (!next && shown) close();
  }, [
    activeId,
    list.loading,
    list.error,
    list.rows,
    list.total,
    list.totalCapped,
    shown,
    close,
    settledId,
  ]);

  // Queuing one job leaves it in the list until it is sent.
  function exclude(id: number) {
    setSelection((current) => {
      const ids = new Set(current.ids);
      if (current.all) ids.add(id);
      else ids.delete(id);
      return {
        ...current,
        ids,
        anchor: current.anchor === id ? null : current.anchor,
      };
    });
  }

  const waiting = (list.revision ?? 0) !== revision.current;
  return {
    key,
    waiting,
    list: waiting
      ? {
          ...list,
          rows: [],
          total: 0,
          totalCapped: false,
          nextCursor: null,
          loading: !list.error,
        }
      : list,
    filter,
    scroll,
    selection: waiting ? NO_SELECTION : selection,
    setSelection,
    activeId: waiting ? null : activeId,
    setActiveId,
    exclude,
  };
}
