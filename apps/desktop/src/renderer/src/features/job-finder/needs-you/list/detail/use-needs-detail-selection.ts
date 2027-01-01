import type { Dispatch, RefObject, SetStateAction } from "react";
import { useEffect, useRef } from "react";
import type { ListSelection } from "../../../lists";
import { clearSelected } from "../../../lists";
import {
  currentWorkItem,
  useWorkThrough,
  type WorkItem,
} from "../../../shared/notices/work-through";
import type { AnswerReceipt } from "../../progress/answer-receipt";
import type { Item } from "../rows/needs-list-items";
import type { useNeedsTaskPage } from "../../task/use-needs-task-page";

export interface NeedsDetailSelection {
  walk: ReturnType<typeof useWorkThrough>["walk"];
  checks: ReturnType<typeof useWorkThrough>["checks"];
  walkItem: WorkItem | null;
  walkThroughState: RefObject<ReturnType<typeof useWorkThrough>["walk"]>;
}

export function useNeedsDetailSelection({
  setActiveId,
  setReadyId,
  setSelection,
  setEditing,
  setCreating,
  setSitesExpanded,
  pinned,
  returnToAnswer,
  setPending,
  tab,
  text,
  kind,
  employer,
  editing,
  creating,
  activeId,
  rows,
  list,
}: {
  setActiveId: Dispatch<SetStateAction<number | null>>;
  setReadyId: Dispatch<SetStateAction<number | null>>;
  setSelection: Dispatch<SetStateAction<ListSelection>>;
  setEditing: Dispatch<SetStateAction<boolean>>;
  setCreating: Dispatch<SetStateAction<boolean>>;
  setSitesExpanded: Dispatch<SetStateAction<boolean | null>>;
  pinned: RefObject<number | null>;
  returnToAnswer: RefObject<AnswerReceipt | null>;
  setPending: ReturnType<typeof useNeedsTaskPage>["setPending"];
  tab: "tasks" | "saved";
  text: string;
  kind: "other" | "question" | "sign_in" | "captcha" | "mfa" | null;
  employer: string;
  editing: boolean;
  creating: boolean;
  activeId: number | null;
  rows: readonly Item[];
  list: ReturnType<typeof useNeedsTaskPage>["list"];
}): NeedsDetailSelection {
  const { walk, checks } = useWorkThrough();
  const walkItem = currentWorkItem(walk);
  const walkThroughState = useRef(walk);
  walkThroughState.current = walk;
  useEffect(() => {
    setActiveId(null);
    setReadyId(null);
    setSelection(clearSelected);
    setEditing(false);
    setCreating(false);
    setSitesExpanded(null);
    pinned.current = null;
    returnToAnswer.current = null;
    setPending(null);
  }, [tab, text, kind, employer]);
  useEffect(() => {
    if (editing || creating) {
      returnToAnswer.current = null;
      setPending(null);
    }
  }, [editing, creating]);
  useEffect(() => {
    if (
      pinned.current !== null &&
      pinned.current === activeId &&
      !rows.some((row) => row.id === activeId)
    )
      return;
    pinned.current = null;
    if (
      !creating &&
      !editing &&
      !list.loading &&
      (activeId === null || !rows.some((row) => row.id === activeId))
    )
      setActiveId(rows[0]?.id ?? null);
  }, [activeId, creating, editing, list.loading, rows]);
  return { walk, checks, walkItem, walkThroughState };
}
