import type { createNeedsYouBulk } from "../workbench/workbench";
import {
  isEligibilityConflictConfirmKey,
  AnswerNeedsYouInputSchema,
  type AnswerNeedsYouInput,
  type AnswerNeedsYouResult,
} from "@nestor/contracts";
import type { JobStore } from "../../shared/store";
import { validateAnswer } from "./reuse/question-format";
import type { createTaskReads } from "../cards/task-reads";

export function createQuestionAnswer(context: {
  get: ReturnType<typeof createTaskReads>["get"];
  bulk: ReturnType<typeof createNeedsYouBulk>;
  sql: JobStore["sql"];
  store: JobStore;
}) {
  const { get, bulk, sql, store } = context;

  return {
    answer(input: AnswerNeedsYouInput): AnswerNeedsYouResult {
      const value = AnswerNeedsYouInputSchema.parse(input);
      const initialTask = get(value.id);
      if (
        value.answerScope === "employer" ||
        value.applicationIds ||
        (value.remember && value.answerScope === "global") ||
        (initialTask && isEligibilityConflictConfirmKey(initialTask.answer_key))
      ) {
        const task = initialTask;
        if (!task || task.resolved_at !== null)
          return { resolved: false, queued: 0 };
        if (task.kind !== "question")
          throw new Error("Finish this step in the browser.");
        const result = bulk.answerGroup({
          taskIds: [value.id],
          answer: value.answer,
          answerScope: isEligibilityConflictConfirmKey(task.answer_key)
            ? "employer"
            : (value.answerScope ?? "employer"),
          applicationIds: value.applicationIds,
          ...(value.profileTarget &&
          !isEligibilityConflictConfirmKey(task.answer_key)
            ? { profileTarget: value.profileTarget }
            : {}),
        });
        // This path keeps its own saved-answer undo; the workbench entry
        // would never be offered.
        if (result.undoId !== null)
          sql("DELETE FROM needs_you_bulk_undo WHERE id = ?").run(
            result.undoId,
          );
        return {
          resolved: !result.leftOpen.includes(value.id),
          queued: result.queued,
        };
      }
      return store.transaction(() => {
        const task = get(value.id);
        if (!task || task.resolved_at !== null)
          return { resolved: false, queued: 0 };
        if (task.kind !== "question")
          throw new Error("Finish this step in the browser.");
        const answer = validateAnswer(task, value.answer);
        const { queued } = bulk.answerQuestion(task, answer, value.remember);
        return { resolved: true, queued };
      });
    },
  };
}
