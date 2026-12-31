import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  isEligibilityConflictConfirmKey,
  isRoleAnswerDraft,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
  type WaitingQuestion,
} from "@nestor/contracts";

import type { Task } from "./needs-you-task";
import { readNeedsYouDraft } from "./needs-you-draft";
import type { Journal } from "./needs-you-journal";
import type {
  GroupAnswerContext,
  GroupAnswerRun,
} from "./needs-you-group-answer-context";
import { answerEligibilityGroup } from "./needs-you-eligibility-group-answer";
import { answerEmployerGroup } from "./needs-you-employer-group-answer";
import { answerSharedGroup } from "./needs-you-shared-group-answer";
import { ensureFactsSnapshot } from "./answer-facts-snapshot";
export function createGroupAnswer(context: GroupAnswerContext) {
  const { sql, store, deps, journal, openLinks, answerQuestion } = context;

  function matchesRoleDraft(
    row: WaitingQuestion,
    answer: string,
    revision: number,
  ) {
    const saved = sql(
      "SELECT * FROM needs_you_drafts WHERE task_id=? AND revision=?",
    ).get(row.taskId, revision);
    if (!saved) return false;
    const draft = readNeedsYouDraft(saved);
    return draft.answer.trim() === answer && isRoleAnswerDraft(draft, row);
  }

  function answerGroup(
    input: NeedsYouTriageCommandInput<"answer_needs_you_group">,
    batch?: { entry: Journal; recipientKey: string },
  ): NeedsYouTriageCommandOutput<"answer_needs_you_group"> {
    const value =
      NEEDS_YOU_TRIAGE_COMMANDS.answer_needs_you_group.input.parse(input);
    if (value.answerScope === "global" && value.applicationIds)
      throw new Error(
        "Choose company or role only to answer selected applications.",
      );
    return store.transaction(() => {
      // The facts waiting forms hold before this answer, for their review.
      ensureFactsSnapshot(store);
      const chosen = [...new Set(value.taskIds)]
        .map((id) => deps.get(id))
        .filter(
          (task): task is Task =>
            !!task && task.kind === "question" && task.resolved_at === null,
        );
      const lead = chosen[0];
      if (!lead)
        throw new Error("These questions were already answered or closed.");
      if (value.draftRevision !== undefined) {
        const draft = sql(
          "SELECT revision FROM needs_you_drafts WHERE task_id=?",
        ).get(lead.id);
        const editedSibling =
          sql(`SELECT 1 FROM needs_you_drafts WHERE task_id IN
          (SELECT value FROM json_each(?)) AND task_id<>? AND trim(answer)<>'' LIMIT 1`).get(
            JSON.stringify(value.taskIds),
            lead.id,
          );
        if (
          lead.id !== value.taskIds[0] ||
          (draft?.revision ?? 0) !== value.draftRevision ||
          editedSibling
        )
          throw new Error(
            "This question changed in another window. Reopen Needs you to review the saved draft.",
          );
      }
      // Refuses an answer that does not fit the question shown.
      let answer: string;
      try {
        answer = deps.validateAnswer(lead, value.answer);
      } catch (error) {
        // Electron forwards the message only. Identify the failed review row
        // without putting the person's answer or the form text in the error.
        if (
          batch &&
          error instanceof Error &&
          error.message === "Choose a valid answer for this question."
        )
          throw new Error(
            `Choose a valid answer for reviewed question ${batch.recipientKey}.`,
            { cause: error },
          );
        throw error;
      }
      const entry = batch?.entry ?? journal.begin();
      const run: GroupAnswerRun = {
        lead,
        chosen,
        answer,
        value,
        entry,
        batch,
        result,
        leftOpen: [],
        resolved: 0,
        queued: 0,
        rechecking: 0,
        savedToProfile: false,
      };

      if (isEligibilityConflictConfirmKey(lead.answer_key))
        return answerEligibilityGroup(context, run);

      if (value.answerScope === "listed" || value.answerScope === "remember") {
        // A role can join the same question between opening it and Save.
        // Never enlarge the displayed set for a listed-only answer.
        if (value.answerScope === "listed") {
          const listed = new Set(value.applicationIds);
          if (
            openLinks([lead.id]).some(
              (link) =>
                (link.state === "needs_you" || link.state === "failed") &&
                !listed.has(link.application_id),
            )
          )
            throw new Error(
              "The waiting roles changed. Review the list before saving.",
            );
        }
        const answered = answerQuestion(
          lead,
          answer,
          value.answerScope === "remember",
          entry,
        );
        return { ...result(), ...answered, undoId: entry.finish("answer") };
      }

      if (value.answerScope === "employer")
        return answerEmployerGroup(context, run);
      return answerSharedGroup(context, run);

      function result() {
        return {
          resolved: run.resolved,
          queued: run.queued,
          rechecking: run.rechecking,
          leftOpen: run.leftOpen,
          savedToProfile: run.savedToProfile,
        };
      }
    });
  }
  return { matchesRoleDraft, answerGroup };
}
