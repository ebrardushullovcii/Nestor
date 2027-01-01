import type { Dispatch, RefObject, SetStateAction } from "react";
import { useCallback, useEffect } from "react";
import { useLocation } from "react-router-dom";
import type { ListSelection } from "../../../lists";
import { useDetailSheet } from "../../../lists";
import { useAssistantNeedsView } from "../../../lists/use-assistant-list-view";
import type { useWorkThrough, WorkItem } from "../../../shared/notices/work-through";
import type { AnswerReceipt } from "../../progress/answer-receipt";
import type { useNeedsTaskPage } from "../../task/use-needs-task-page";

export function useOpenNeedsRow({
  returnToAnswer,
  setPending,
  setEditing,
  setReadyId,
  setActiveId,
  pinned,
  setCreating,
  searchParams,
  editing,
  tab,
  text,
  kind,
  setSelection,
  setTab,
  setText,
  setSearchParams,
  walkItem,
  walk,
}: {
  returnToAnswer: RefObject<AnswerReceipt | null>;
  setPending: ReturnType<typeof useNeedsTaskPage>["setPending"];
  setEditing: Dispatch<SetStateAction<boolean>>;
  setReadyId: Dispatch<SetStateAction<number | null>>;
  setActiveId: Dispatch<SetStateAction<number | null>>;
  pinned: RefObject<number | null>;
  setCreating: Dispatch<SetStateAction<boolean>>;
  searchParams: URLSearchParams;
  editing: boolean;
  tab: "tasks" | "saved";
  text: string;
  kind: "other" | "question" | "sign_in" | "captcha" | "mfa" | null;
  setSelection: Dispatch<SetStateAction<ListSelection>>;
  setTab: Dispatch<SetStateAction<"tasks" | "saved">>;
  setText: Dispatch<SetStateAction<string>>;
  setSearchParams: (
    update: (previous: URLSearchParams) => URLSearchParams,
    options?: { replace?: boolean },
  ) => void;
  walkItem: WorkItem | null;
  walk: ReturnType<typeof useWorkThrough>["walk"];
}) {
  // Stacked beside a docked assistant, an item opens as a sheet over the
  // list instead of below it on a scrolling page.
  const sheet = useDetailSheet();
  const activate = useCallback((id: number) => {
    returnToAnswer.current = null;
    setPending(null);
    setEditing(false);
    setReadyId(null);
    setActiveId(id);
    pinned.current = null;
    setCreating(false);
  }, []);
  const openRow = useCallback(
    (id: number) => {
      activate(id);
      sheet.openIfStacked();
    },
    [activate, sheet.openIfStacked],
  );
  useAssistantNeedsView(searchParams.get("needs"), {
    requestId: useLocation().key,
    canApply: !editing,
    current: { tab, text, kind },
    setSelection,
    setFocus: (id) => {
      openRow(id);
      pinned.current = id;
    },
    applyView: (view) => {
      if (view.tab !== undefined) setTab(view.tab);
      if (view.text !== undefined) setText(view.text);
      if (view.kind !== undefined && view.kind !== kind)
        setSearchParams(
          (previous) => {
            const next = new URLSearchParams(previous);
            if (view.kind) next.set("kind", view.kind);
            else next.delete("kind");
            return next;
          },
          { replace: true },
        );
    },
  });
  // A walk's question opens in the detail pane; its sites open in the browser.
  const walkTaskId =
    walkItem?.kind === "task" && !walk?.paused ? walkItem.id : null;
  useEffect(() => {
    if (walkTaskId === null) return;
    openRow(walkTaskId);
    pinned.current = walkTaskId;
  }, [walkTaskId, openRow]);
  return { sheet, activate, openRow };
}
