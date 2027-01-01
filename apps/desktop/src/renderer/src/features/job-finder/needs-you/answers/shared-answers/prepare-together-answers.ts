import type { WaitingQuestion } from "@nestor/contracts";
import { waitingQuestionKey } from "@nestor/contracts";
import type { Dispatch, SetStateAction } from "react";
import {
  companiesLine,
  distinctRoleLabels,
  plural,
} from "../../../shared/triage-format";
import type { AnswerRecipient } from "../../progress/answer-progress";
import { reviewedAnswerError } from "../reviewed-answer-error";
import type { useUndoableAction } from "../../workbench/use-triage";
import { runTriage } from "../../workbench/use-triage";

export function prepareTogetherAnswers({
  rows,
  excluded,
  edits,
  answer,
  setEdits,
  setError,
  setFocus,
  setBusy,
  undoable,
  onSaved,
  onClose,
}: {
  rows: WaitingQuestion[] | undefined;
  excluded: Set<string>;
  edits: Map<string, string>;
  answer: string;
  setEdits: Dispatch<SetStateAction<Map<string, string>>>;
  setError: Dispatch<
    SetStateAction<string | { key: string; message: string } | undefined>
  >;
  setFocus: Dispatch<SetStateAction<{ key: string } | undefined>>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  undoable: ReturnType<typeof useUndoableAction>;
  onSaved: (recipients: AnswerRecipient[], undoId: number | null) => void;
  onClose: () => void;
}) {
  const chosen =
    rows?.filter((q) => !excluded.has(waitingQuestionKey(q))) ?? [];
  const shared = chosen.filter((q) => !edits.has(waitingQuestionKey(q)));
  const commonPrompt = rows?.every((q) => q.prompt === rows[0]?.prompt)
    ? rows[0]?.prompt
    : undefined;
  const lead = shared[0];
  const roleLabels = distinctRoleLabels(
    (rows ?? []).map((q) => ({
      id: q.applicationId,
      parts: [q.title, q.company, q.location],
    })),
  );
  const count = new Set(shared.map((q) => q.applicationId)).size;
  const answers = chosen.map((question) => ({
    question,
    answer: edits.get(waitingQuestionKey(question)) ?? answer,
  }));
  const edit = (key: string, value?: string) => {
    const next = new Map(edits);
    if (value === undefined) next.delete(key);
    else next.set(key, value);
    setEdits(next);
    setError(undefined);
  };
  const editSeparately = (key: string) => {
    // Keep the person's wording, even if this form offers different choices.
    edit(key, edits.get(key) ?? answer);
    setFocus({ key });
  };
  const save = async () => {
    setBusy(true);
    setError(undefined);
    const result = await undoable(
      () =>
        runTriage("answer_reviewed_questions", { answers }).catch(
          (reason: unknown) => {
            const failure = reviewedAnswerError(reason, chosen);
            const message =
              typeof failure === "string" ? failure : failure.message;
            setError(failure);
            throw new Error(message, { cause: reason });
          },
        ),
      ({ saved, queued, changed }) => {
        const keys = new Set(saved);
        const companies = chosen
          .filter((q) => keys.has(waitingQuestionKey(q)))
          .map((q) => q.company);
        return {
          title: [
            `Saved ${plural(saved.length, "answer", "answers")}.`,
            queued
              ? `${plural(queued, "application queued", "applications queued")}.`
              : "",
            changed.length ? "Changed questions stayed open." : "",
          ]
            .filter(Boolean)
            .join(" "),
          description: companiesLine([...new Set(companies)]),
          ...(changed.length ? { tone: "warning" as const } : {}),
        };
      },
    );
    setBusy(false);
    if (!result) return;
    const saved = new Set(result.saved);
    const roles = new Map<number, AnswerRecipient>();
    for (const q of chosen) {
      if (saved.has(waitingQuestionKey(q)))
        roles.set(q.applicationId, {
          id: q.applicationId,
          jobId: q.jobId,
          title: q.title,
          company: q.company,
        });
    }
    if (roles.size) onSaved([...roles.values()], result.undoId);
    onClose();
  };
  return {
    chosen,
    shared,
    commonPrompt,
    lead,
    roleLabels,
    count,
    answers,
    edit,
    editSeparately,
    save,
  };
}
