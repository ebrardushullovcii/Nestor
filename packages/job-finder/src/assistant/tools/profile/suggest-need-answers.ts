import {
  AssistantSuggestedAnswersPartSchema,
  waitingQuestionKey,
} from "@nestor/contracts";
import { z } from "zod";
import { assistantToolParameters } from "../../actions/command-tools";
import type { RunNeedsYouCommand } from "../../actions/needs-you-command-runner";
import { defineTool } from "../../turns/tool-kit";

const suggestion = AssistantSuggestedAnswersPartSchema.shape.suggestions.element
  .pick({
    taskId: true,
    applicationId: true,
    answer: true,
    evidence: true,
  })
  .extend({
    additionalApplicationIds: z.array(z.number().int().positive()).optional(),
  })
  .strict();
const input = z.object({ suggestions: z.array(suggestion).min(1) }).strict();

/** The application and the actual wording come from current links in SQLite.
 * The model writes the proposed answer and explains the evidence for it. */
export function suggestNeedAnswersTool(run: RunNeedsYouCommand) {
  return defineTool({
    name: "suggest_need_answers",
    group: "workspace",
    effect: "read",
    description:
      "Show editable answers for review without saving or resuming. Use taskId and applicationId pairs from read_need_questions. For the same answer and evidence on more roles of this task, list those IDs in additionalApplicationIds. Cite what establishes each answer, including any specific commitment beyond a general preference. Missing experience on a résumé alone cannot establish No or zero. Use exact option text, or a JSON array as a string for multi_choice. Leave drafts and unknowns alone. Never put secrets here.",
    input,
    parameters: assistantToolParameters(input),
    label: () => "Preparing answers for review",
    async execute({ suggestions }, { session }) {
      const taskIds = [...new Set(suggestions.map((row) => row.taskId))];
      const waiting = await run("read_need_questions", { taskIds });
      session.assertCurrent();
      const questions = new Map(
        waiting.map((row) => [waitingQuestionKey(row), row]),
      );
      const proposed = new Map<
        string,
        Omit<z.infer<typeof suggestion>, "additionalApplicationIds"> & {
          sharedFromApplicationId?: number;
        }
      >();
      for (const { additionalApplicationIds = [], ...row } of suggestions) {
        for (const applicationId of [
          row.applicationId,
          ...additionalApplicationIds,
        ]) {
          const target = {
            ...row,
            applicationId,
            ...(additionalApplicationIds.length
              ? { sharedFromApplicationId: row.applicationId }
              : {}),
          };
          proposed.set(waitingQuestionKey(target), target);
        }
      }
      const unavailable: { taskId: number; applicationId: number }[] = [];
      const rows = [];
      for (const [id, value] of proposed) {
        const row = questions.get(id);
        if (row) rows.push({ ...row, ...value });
        else
          unavailable.push({
            taskId: value.taskId,
            applicationId: value.applicationId,
          });
      }
      return {
        summary: `Offered ${rows.length} for review. ${unavailable.length} no longer waiting. No answers saved or applications resumed.`,
        data: { offered: rows.length, unavailable },
        parts: rows.length
          ? [{ type: "suggested_answers", suggestions: rows }]
          : [],
      };
    },
  });
}
