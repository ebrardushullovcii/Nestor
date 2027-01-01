import { SavedFormAnswerChangeSchema } from "@nestor/contracts";

import type { createRowUndo } from "../../../shared/row-undo";
import type { JobStore } from "../../../shared/store";
import { ensureFactsSnapshot } from "./answer-facts-snapshot";

export function createSavedAnswerUndo(context: {
  store: JobStore;
  undo: ReturnType<typeof createRowUndo>;
  savedAnswersChanged: () => void;
  answerState: AnswerChangeState;
}) {
  const { store, undo, savedAnswersChanged, answerState } = context;

  return {
    changeAnswers<T>(work: () => T) {
      return store.transaction(() => {
        const change = undo.begin();
        answerState.current = change;
        try {
          const value = work();
          const result = change.finish();
          const answerChanges = undo.changes(result.undoId).map((item) => {
            const row = item.after ?? item.before;
            return SavedFormAnswerChangeSchema.parse({
              id: row?.id,
              prompt: row?.prompt,
              before: item.before?.answer ?? null,
              after: item.after?.answer ?? null,
            });
          });
          return { value, ...result, answerChanges };
        } finally {
          answerState.current = null;
        }
      });
    },
    undoAnswerChange: (undoId: number) =>
      store.transaction(() => {
        ensureFactsSnapshot(store);
        const result = undo.undo(undoId);
        if (result.changed) savedAnswersChanged();
        return result;
      }),
  };
}

export interface AnswerChangeState {
  current: ReturnType<ReturnType<typeof createRowUndo>["begin"]> | null;
}
