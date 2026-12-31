import {
  normalizeFormQuestionPrompt,
  type SavedFormAnswer,
  type NeedsYouTask,
} from "@nestor/contracts";
import { APPLICATION_NOT_ARCHIVED } from "../status/status";
import type { JobStore } from "../shared/store";
import { type Task, type SavedLookup, toTask } from "./needs-you-task";
import { SHARED_ANSWER_TARGET } from "./needs-you-card-queries";
import {
  uniquePromptAnswer,
  validateAnswer,
} from "./needs-you-question-format";
import type { createAnswerRecordReads } from "./needs-you-answer-record-reads";
import type { createTaskReads } from "./needs-you-task-reads";
import type { createQuestionResolution } from "./needs-you-question-resolution";
import type { createWaitingTarget } from "./needs-you-waiting-target";

export function createQuestionReuseReview(context: {
  sql: JobStore["sql"];
  savedAnswer: ReturnType<typeof createAnswerRecordReads>["savedAnswer"];
  store: JobStore;
  get: ReturnType<typeof createTaskReads>["get"];
  resolve: ReturnType<typeof createQuestionResolution>["resolve"];
  uniqueWaitingTarget: ReturnType<
    typeof createWaitingTarget
  >["uniqueWaitingTarget"];
}) {
  const { sql, savedAnswer, store, get, resolve, uniqueWaitingTarget } =
    context;

  return {
    /** Full, current reusable question/answer pairs for semantic comparison.
     * Selection, scope, drafts and option identity remain repository-owned. */
    questionReuseCandidates(): {
      task: NeedsYouTask;
      answers: SavedFormAnswer[];
      applications: number[];
    }[] {
      const tasks = sql(`SELECT DISTINCT t.* FROM needs_you t
        JOIN application_needs_you n ON n.task_id=t.id
        JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
        WHERE t.kind='question' AND t.reuse_prompt=1 AND t.resolved_at IS NULL
          AND a.state IN ('needs_you','failed') AND ${SHARED_ANSWER_TARGET}
        ORDER BY t.id`).all() as Task[];
      return tasks.flatMap((row) => {
        const task = toTask(row);
        const answers = (
          sql(`SELECT id FROM form_answers WHERE needs_confirmation=0
          AND country=? AND site_origin=? ORDER BY id`).all(
            row.country,
            row.site_origin,
          ) as { id: number }[]
        )
          .map(({ id }) => savedAnswer(id))
          .filter((answer): answer is SavedFormAnswer => answer !== null);
        // An exact answer refused by this attempt is not silently overridden.
        if (answers.some((answer) => answer.key === task.key)) return [];
        const applications =
          sql(`SELECT DISTINCT n.application_id AS id FROM application_needs_you n
          JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
          WHERE n.task_id=? AND a.state IN ('needs_you','failed') AND ${APPLICATION_NOT_ARCHIVED}
          ORDER BY n.application_id`).all(row.id) as {
            id: number;
          }[];
        return answers.length
          ? [
              {
                task,
                answers,
                applications: applications.map(({ id }) => id),
              },
            ]
          : [];
      });
    },
    /** Resolve only a still-identical snapshot checked outside the transaction. */
    resolveQuestionReuse(input: {
      snapshot: string;
      matches: { taskId: number; answerId: number; answer: string }[];
    }): number {
      return store.transaction(() => {
        const current = this.questionReuseCandidates();
        if (JSON.stringify(current) !== input.snapshot) return 0;
        let queued = 0;
        for (const match of input.matches) {
          const candidate = current.find(
            (entry) => entry.task.id === match.taskId,
          );
          const saved = candidate?.answers.find(
            (entry) => entry.id === match.answerId,
          );
          const task = get(match.taskId);
          if (!candidate || !saved || !task || task.resolved_at !== null)
            continue;
          let answer: string;
          try {
            answer = validateAnswer(task, match.answer);
          } catch {
            continue;
          }
          queued += resolve(task, answer, "reuse", saved.id);
        }
        return queued;
      });
    },
    /** Reuse saved human answers for older exact-key handovers, without overriding an exact refusal. */
    reconcileSavedQuestions(): number {
      return store.transaction(() => {
        const waiting = sql(`SELECT DISTINCT t.* FROM needs_you t
          JOIN application_needs_you n ON n.task_id=t.id
          JOIN applications a ON a.id=n.application_id AND a.attempt=n.attempt
          WHERE t.kind='question' AND t.reuse_prompt=1 AND t.resolved_at IS NULL AND a.state IN ('needs_you','failed')
            AND ${SHARED_ANSWER_TARGET}`).all() as Task[];
        let queued = 0;
        for (const task of waiting) {
          const scopeSaved = sql(`SELECT * FROM form_answers
            WHERE needs_confirmation=0 AND country=? AND site_origin=? ORDER BY updated_at DESC,id DESC`).all(
            task.country,
            task.site_origin,
          ) as SavedLookup[];
          const exactKeySaved = scopeSaved.find(
            (entry) => entry.answer_key === task.answer_key,
          );
          if (
            !exactKeySaved ||
            !uniquePromptAnswer([exactKeySaved], task.prompt) ||
            !uniquePromptAnswer(scopeSaved, task.prompt) ||
            normalizeFormQuestionPrompt(exactKeySaved.prompt) ===
              normalizeFormQuestionPrompt(task.prompt)
          )
            continue;
          if (
            !uniqueWaitingTarget(
              task,
              exactKeySaved.prompt,
              exactKeySaved.answer,
            )
          )
            continue;
          let answer: string;
          try {
            answer = validateAnswer(task, exactKeySaved.answer);
          } catch {
            continue;
          }
          queued += resolve(task, answer, "reuse", exactKeySaved.id);
        }
        return queued;
      });
    },
  };
}
