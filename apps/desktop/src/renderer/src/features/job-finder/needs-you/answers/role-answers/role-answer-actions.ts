import type { WaitingQuestion } from "@nestor/contracts";
import { waitingQuestionKey } from "@nestor/contracts";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { plural } from "../../../shared/triage-format";
import type {
  AnswerFollowUp,
  AnswerRecipient,
} from "../../progress/answer-progress";
import { describeError } from "../../task/task-answer-copy";
import type { useUndoableAction } from "../../workbench/use-triage";
import { runTriage } from "../../workbench/use-triage";
import type { Flush, Role } from "../../list/rows/waiting-roles";

export function roleAnswerActions({
  shown,
  values,
  destinations,
  flushes,
  setBusy,
  back,
  setError,
  busy,
  remembered,
  undoable,
  followUp,
}: {
  shown: Role;
  values: Map<number, string>;
  destinations: Map<number, WaitingQuestion[]>;
  flushes: RefObject<Map<number, Flush>>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  back: () => void;
  setError: Dispatch<SetStateAction<string | undefined>>;
  busy: boolean;
  remembered: Set<number>;
  undoable: ReturnType<typeof useUndoableAction>;
  followUp: AnswerFollowUp;
}) {
  const submit = shown.fields.filter(
    (f) => !f.held && values.get(f.question.taskId)?.trim(),
  );
  const complete = submit.length === shown.fields.length && !shown.steps.length;
  const roleCount = new Set([
    shown.id,
    ...submit.flatMap((f) =>
      (destinations.get(f.question.taskId) ?? []).map(
        (row) => row.applicationId,
      ),
    ),
  ]).size;
  const flushEdits = async () => {
    const revisions = new Map<number, number>();
    await Promise.all(
      [...flushes.current].map(async ([id, flush]) =>
        revisions.set(id, await flush()),
      ),
    );
    return revisions;
  };
  const leave = async () => {
    setBusy(true);
    try {
      await flushEdits();
      back();
    } catch (reason) {
      setError(describeError(reason));
      setBusy(false);
    }
  };
  const save = async () => {
    if (busy || !submit.length) return;
    setBusy(true);
    setError(undefined);
    try {
      const revisions = await flushEdits();
      const answers = submit.map(({ question, rememberCountry }) => {
        const alsoFor = destinations.get(question.taskId);
        return {
          question,
          answer: values.get(question.taskId)!,
          draftRevision: revisions.get(question.taskId)!,
          ...(alsoFor?.length ? { alsoFor } : {}),
          ...(rememberCountry !== null && remembered.has(question.taskId)
            ? { saveForFuture: true as const }
            : {}),
        };
      });
      const result = await undoable(
        () => runTriage("answer_reviewed_questions", { answers }),
        ({ saved, changed, queued }) =>
          changed.length
            ? {
                title: `${saved.length} saved. ${plural(changed.length, "question changed", "questions changed")}. Review the remaining steps.`,
                tone: "warning",
              }
            : [
                `Saved ${plural(answers.length, "answer", "answers")}.`,
                queued
                  ? plural(
                      queued,
                      "application queued",
                      "applications queued",
                    ) + "."
                  : "",
              ]
                .filter(Boolean)
                .join(" "),
      );
      if (!result) {
        setError("Couldn't save your answers. Check the fields and try again.");
        return;
      }
      if (result.saved.length) {
        const recipients = savedRecipients(answers, new Set(result.saved));
        followUp.setRecipients(recipients, result.undoId);
      }
      back();
    } catch (reason) {
      setError(describeError(reason));
    } finally {
      setBusy(false);
    }
  };
  return { submit, complete, roleCount, leave, save };
}

function savedRecipients(
  answers: readonly {
    question: WaitingQuestion;
    alsoFor?: WaitingQuestion[];
  }[],
  saved: ReadonlySet<string>,
) {
  const recipients = new Map<number, AnswerRecipient>();
  for (const { question, alsoFor } of answers) {
    for (const q of [question, ...(alsoFor ?? [])]) {
      if (!saved.has(waitingQuestionKey(q))) continue;
      recipients.set(q.applicationId, {
        id: q.applicationId,
        jobId: q.jobId,
        company: q.company,
        title: q.title,
      });
    }
  }
  return [...recipients.values()];
}
