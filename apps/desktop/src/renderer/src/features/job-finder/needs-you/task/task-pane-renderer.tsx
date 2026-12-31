import type { Dispatch, RefObject, SetStateAction } from "react";
import type { AnswerReceipt } from "../progress/answer-receipt";
import { TaskPane } from "./task-pane";
import type { useNeedsTaskPage } from "./use-needs-task-page";
import type { useUndoableAction } from "../workbench/use-triage";
import { runTriage } from "../workbench/use-triage";

export function taskPaneRenderer({
  editor,
  searchParams,
  setPending,
  pinned,
  setEditor,
  setActiveId,
  pendingProgress,
  setEditing,
  missing,
  undoable,
  resolved,
}: {
  editor: number;
  searchParams: URLSearchParams;
  setPending: ReturnType<typeof useNeedsTaskPage>["setPending"];
  pinned: RefObject<number | null>;
  setEditor: Dispatch<SetStateAction<number>>;
  setActiveId: Dispatch<SetStateAction<number | null>>;
  pendingProgress: boolean;
  setEditing: Dispatch<SetStateAction<boolean>>;
  missing: (id: number) => void;
  undoable: ReturnType<typeof useUndoableAction>;
  resolved: (id: number, message: string, answer?: AnswerReceipt) => void;
}) {
  const taskPane = (id: number, preparing: boolean) => (
    <TaskPane
      key={`task:${preparing ? editor + 1 : editor}:${id}:${searchParams.get("applicationId") ?? ""}`}
      id={id}
      onPrepared={
        preparing
          ? (available) => {
              setPending(null);
              if (!available) return;
              pinned.current = id;
              setEditor((value) => value + 1);
              setActiveId(id);
            }
          : undefined
      }
      pendingProgress={pendingProgress}
      forApplicationId={
        Number(searchParams.get("stepId")) === id
          ? Number(searchParams.get("applicationId")) || null
          : null
      }
      onEditing={setEditing}
      onMissing={missing}
      onPark={async (id, parked) => {
        const result = await undoable(
          () => runTriage("park_needs_you", { taskIds: [id], parked }),
          ({ changed }) =>
            !changed
              ? {
                  title: "This item already changed.",
                  tone: "warning",
                }
              : parked
                ? "Parked for later."
                : "Back in Needs you.",
        );
        return result !== null;
      }}
      onResolved={resolved}
    />
  );
  return { taskPane };
}
