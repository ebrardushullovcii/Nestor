import {
  NEEDS_YOU_TRIAGE_COMMANDS,
  reusableAnswerCountry,
  waitingQuestionKey,
  sameWaitingQuestion,
  type NeedsYouTriageCommandInput,
  type NeedsYouTriageCommandOutput,
} from "@nestor/contracts";
import type { JobStore } from "../../../shared/store";
import type { createJournal } from "../../workbench/journal";
import { type NeedsYouBulkDeps } from "../../workbench/workbench-context";
import type { createWorkbenchLinks } from "../../workbench/workbench-links";
import type { createGroupAnswer } from "../group/group-answer";
import type { createReusableAnswerWrites } from "./reusable-answer-writes";
export function createReviewedAnswers(context: {
  store: JobStore;
  waitingQuestions: ReturnType<typeof createWorkbenchLinks>["waitingQuestions"];
  journal: ReturnType<typeof createJournal>;
  matchesRoleDraft: ReturnType<typeof createGroupAnswer>["matchesRoleDraft"];
  deps: NeedsYouBulkDeps;
  answerGroup: ReturnType<typeof createGroupAnswer>["answerGroup"];
  writeReusableAnswer: ReturnType<
    typeof createReusableAnswerWrites
  >["writeReusableAnswer"];
}) {
  const {
    store,
    waitingQuestions,
    journal,
    matchesRoleDraft,
    deps,
    answerGroup,
    writeReusableAnswer,
  } = context;

  function answerReviewedQuestions(
    input: NeedsYouTriageCommandInput<"answer_reviewed_questions">,
  ): NeedsYouTriageCommandOutput<"answer_reviewed_questions"> {
    const { answers } =
      NEEDS_YOU_TRIAGE_COMMANDS.answer_reviewed_questions.input.parse(input);
    return store.transaction(() => {
      const waiting = new Map(
        waitingQuestions(answers.map(({ question }) => question.taskId)).map(
          (row) => [waitingQuestionKey(row), row],
        ),
      );
      const journalEntry = journal.begin();
      const saved: string[] = [];
      const changed: string[] = [];
      let queued = 0;
      for (const {
        question,
        answer,
        draftRevision,
        alsoFor = [],
        saveForFuture,
      } of answers) {
        const key = waitingQuestionKey(question);
        const row = waiting.get(key);
        // Suggestions cannot consume drafts. Only the editor of the original
        // role can explicitly include other recipients when it saves.
        const ownsDraft =
          draftRevision !== undefined &&
          row?.hasDraft &&
          matchesRoleDraft(row, answer, draftRevision);
        if (
          !row ||
          ((row.hasDraft || draftRevision !== undefined) && !ownsDraft) ||
          !sameWaitingQuestion(
            ownsDraft ? { ...question, hasDraft: true } : question,
            row,
          )
        ) {
          changed.push(key);
          continue;
        }
        const recipients = new Map([[key, row]]);
        for (const shown of alsoFor) {
          const recipientKey = waitingQuestionKey(shown);
          const live = waiting.get(recipientKey);
          if (
            !ownsDraft ||
            !live ||
            live.taskId !== row.taskId ||
            !sameWaitingQuestion({ ...shown, hasDraft: true }, live)
          )
            break;
          recipients.set(recipientKey, live);
        }
        // A changed form must not take the draft away from its editor or
        // move it to a newly arrived role in the same employer's group.
        if (recipients.size !== 1 + alsoFor.length) {
          changed.push(key);
          continue;
        }
        // Remember exactly the reviewed wording, options and country. The
        // broad answerGroup path also resolves linked tasks, which may include
        // roles the person hasn't selected in this editor.
        const remember = saveForFuture && deps.get(row.taskId);
        const country = reusableAnswerCountry(row);
        if (saveForFuture && (!ownsDraft || !remember || country === null)) {
          changed.push(key);
          continue;
        }
        for (const [recipientKey, recipient] of recipients) {
          waiting.delete(recipientKey);
          const result = answerGroup(
            {
              taskIds: [row.taskId],
              applicationIds: [recipient.applicationId],
              answerScope: "employer",
              answer,
              ...(recipientKey === key && draftRevision !== undefined
                ? { draftRevision }
                : {}),
            },
            { entry: journalEntry, recipientKey },
          );
          queued += result.queued;
          saved.push(recipientKey);
        }
        if (remember && country !== null) {
          journalEntry.capture("application_facts_revision", { id: 1 });
          writeReusableAnswer(
            journalEntry,
            { key: remember.answer_key, country },
            row,
            answer,
          );
        }
      }
      return {
        saved,
        changed,
        queued,
        undoId: journalEntry.finish("reviewed_answers"),
      };
    });
  }
  return { answerReviewedQuestions };
}
