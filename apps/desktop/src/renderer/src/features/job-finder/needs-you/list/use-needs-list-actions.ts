import type { ToastInput } from "@renderer/components/ui/toast";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useCallback, useRef } from "react";
import type { ListSelection } from "../../lists";
import {
  countSelected,
  isSelected,
  NO_SELECTION,
  stepSelectAll,
  toggleSelection,
  useListKeys,
} from "../../lists";
import type { useWorkThrough } from "../../shared/notices/work-through";
import { currentWorkItem, workThrough } from "../../shared/notices/work-through";
import type { AnswerFollowUp } from "../progress/answer-progress";
import type { AnswerReceipt } from "../progress/answer-receipt";
import type { Item, SiteRow } from "./rows/needs-list-items";
import { isSite } from "./rows/needs-list-items";
import { useNeedsSelection } from "./use-needs-selection";
import type { useNeedsSiteRows } from "./rows/use-needs-site-rows";
import type { useNeedsTaskPage } from "../task/use-needs-task-page";
import type { useUndoableAction } from "../workbench/use-triage";

type NeedsListActionsInput = {
  setSelection: Dispatch<SetStateAction<ListSelection>>;
  rows: readonly Item[];
  selection: ListSelection;
  list: ReturnType<typeof useNeedsTaskPage>["list"];
  tab: "tasks" | "saved";
  text: string;
  kind: "other" | "question" | "sign_in" | "captcha" | "mfa" | null;
  employer: string;
  siteCount: number;
  pinned: RefObject<number | null>;
  setActiveId: Dispatch<SetStateAction<number | null>>;
  activeId: number | null;
  siteRows: SiteRow[];
  activate: (id: number) => void;
  showSites: boolean;
  sites: ReturnType<typeof useNeedsSiteRows>["sites"];
  readyId: number | null;
  creating: boolean;
  setRecipients: AnswerFollowUp["setRecipients"];
  walkThroughState: RefObject<ReturnType<typeof useWorkThrough>["walk"]>;
  returnToAnswer: RefObject<AnswerReceipt | null>;
  setPending: ReturnType<typeof useNeedsTaskPage>["setPending"];
  setEditing: Dispatch<SetStateAction<boolean>>;
  answerUndoable: ReturnType<typeof useUndoableAction>;
  showToast: (toast: ToastInput) => void;
};

export function useNeedsListActions({
  setSelection,
  rows,
  selection,
  list,
  tab,
  text,
  kind,
  employer,
  siteCount,
  pinned,
  setActiveId,
  activeId,
  siteRows,
  activate,
  showSites,
  sites,
  readyId,
  creating,
  setRecipients,
  walkThroughState,
  returnToAnswer,
  setPending,
  setEditing,
  answerUndoable,
  showToast,
}: NeedsListActionsInput) {
  const toggle = (id: number, shift: boolean) =>
    setSelection((value) => toggleSelection(value, id, shift, rows));
  const resolvedSelection = useNeedsSelection({
    selection,
    setSelection,
    rows,
    loading: list.loading,
    tab,
    text,
    kind,
    employer,
  });
  const visibleSelection = resolvedSelection.selection;
  // Counted the way the list shows them (and Work through takes them): the
  // sign-ins of one site are one row once every site is read.
  const total = list.total + (tab === "tasks" ? siteCount : 0);
  const selectedCount = countSelected(visibleSelection, total);
  const missing = useCallback((id: number) => {
    if (pinned.current === id) pinned.current = null;
    setActiveId((current) => (current === id ? null : current));
  }, []);
  const active =
    rows.find((row) => row.id === activeId) ??
    siteRows.find((row) => row.id === activeId);
  const site = active && isSite(active) ? active : undefined;
  useListKeys({
    rows,
    activeId,
    setActiveId: activate,
    toggle,
    selectAll: () =>
      setSelection((current) =>
        stepSelectAll(
          current,
          latest.current.rows,
          latest.current.list.nextCursor === null &&
            !latest.current.list.totalCapped &&
            latest.current.rows.length >= latest.current.total,
        ),
      ),
    clearSelection: () => setSelection(NO_SELECTION),
    loadMore: () =>
      void (list.nextCursor !== null || !showSites
        ? list.loadMore()
        : sites.loadMore()),
    filterSelector: "#needs-you-filter",
  });
  const currentList = {
    list,
    rows,
    selection: visibleSelection,
    activeId: readyId === null && !creating ? activeId : null,
    tab,
    total,
  };
  const latest = useRef(currentList);
  latest.current = currentList;
  const resolved = useCallback(
    (id: number, message: string, answer?: AnswerReceipt) => {
      if (answer)
        setRecipients(
          answer.result.recipients ?? answer.roles,
          answer.result.undoId,
          answer.answered,
        );
      const { list, rows, selection, activeId, tab } = latest.current;
      const next = nextTaskAfter(rows, selection, id);
      if (tab === "tasks") list.removeRows((value) => value === id);
      // A walk on this question moves on to its own next item.
      const walking = currentWorkItem(walkThroughState.current)?.id === id;
      if (walking) workThrough.finished(id);
      if (tab === "tasks" && activeId === id) {
        returnToAnswer.current = answer && !walking ? answer : null;
        if (answer && !walking && next && !isSite(next))
          setPending({ before: list, id: next.id });
        else if (!walking) setActiveId(next?.id ?? null);
        setEditing(false);
      }
      if (tab === "tasks")
        setSelection((value) =>
          value.all
            ? value
            : {
                ...value,
                ids: new Set([...value.ids].filter((value) => value !== id)),
              },
        );
      if (answer) {
        void answerUndoable(
          answer.result,
          () => ({ title: message, description: answer.description }),
          () => {
            if (returnToAnswer.current !== answer) return;
            returnToAnswer.current = null;
            setPending({ before: latest.current.list, id });
          },
        );
      } else {
        showToast({ title: message, tone: "success" });
        void list.refresh();
      }
    },
    [showToast, setRecipients, answerUndoable],
  );
  return {
    toggle,
    resolvedSelection,
    visibleSelection,
    total,
    selectedCount,
    missing,
    site,
    resolved,
  };
}

function nextTaskAfter(
  rows: readonly Item[],
  selection: ListSelection,
  id: number,
) {
  return (
    rows.find((row) => row.id !== id && isSelected(selection, row.id)) ??
    rows.find((row) => row.id > id) ??
    rows.find((row) => row.id !== id)
  );
}
