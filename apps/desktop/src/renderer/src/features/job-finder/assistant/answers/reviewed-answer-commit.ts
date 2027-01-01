import { WaitingQuestionSchema } from "@nestor/contracts";
import { reviewedAnswerError } from "../../needs-you/answers/reviewed-answer-error";
import { describeFailure } from "../../shared/notices/describe-failure";

import type { useAnswerReview, useReviewedAnswers } from "./use-answer-review";

export function makeReviewedAnswerCommit(
  review: ReturnType<typeof useAnswerReview>,
  answers: ReturnType<typeof useReviewedAnswers>,
  refresh: (afterCommit?: boolean) => Promise<void>,
) {
  const { draft, remember, setBusy, setNotice, setActionError } = review;
  const { undoId, picked } = answers;
  async function commit(undo: boolean) {
    if (draft.busy.read()) return;
    remember();
    setBusy(true);
    setNotice(null);
    setActionError(null);
    try {
      if (undo && undoId) await undoReviewedAnswers(undoId, review);
      else if (!undo && picked.length)
        await saveReviewedAnswers(answers, review);
      await refresh(true);
    } catch (reason) {
      setActionError(
        undo
          ? describeFailure(reason, { action: "Undo these answers" })
              .userMessage
          : reviewedAnswerError(reason, picked),
      );
    } finally {
      setBusy(false);
    }
  }

  return commit;
}

async function undoReviewedAnswers(
  undoId: number,
  { setBatches, setNotice, setActionError }: ReturnType<typeof useAnswerReview>,
) {
  const result = await window.nestor.needsYou.triage("undo_needs_you_bulk", {
    undoId,
  });
  setBatches((prior) =>
    prior.flatMap((batch) => {
      if (batch.undoId !== undoId) return [batch];
      return result.skipped ? [{ ...batch, undoId: null }] : [];
    }),
  );
  setNotice(
    result.skipped
      ? "Restored what was still unchanged. Later work was kept."
      : "Undid the reviewed answers. Anything already sent stays sent.",
  );
  if (result.applyStartError)
    setActionError(
      `Undo saved. Apply couldn’t start. ${result.applyStartError}`,
    );
}
async function saveReviewedAnswers(
  { picked, answerFor }: ReturnType<typeof useReviewedAnswers>,
  {
    setBatches,
    setSelected,
    setNotice,
    setActionError,
  }: ReturnType<typeof useAnswerReview>,
) {
  const result = await window.nestor.needsYou.triage(
    "answer_reviewed_questions",
    {
      answers: picked.map((question) => ({
        question: WaitingQuestionSchema.parse(question),
        answer: answerFor(question),
      })),
    },
  );
  const { saved, changed, undoId } = result;
  if (saved.length) setBatches((prior) => [...prior, { saved, undoId }]);
  const handled = new Set([...saved, ...changed]);
  setSelected(
    (prior) => new Set([...prior].filter((key) => !handled.has(key))),
  );
  setNotice(
    [
      result.saved.length
        ? `Saved ${result.saved.length} ${result.saved.length === 1 ? "answer" : "answers"}.`
        : "No answers saved.",
      result.changed.length
        ? `${result.changed.length} changed while you reviewed them and were left alone.`
        : "",
    ]
      .filter(Boolean)
      .join(" "),
  );
  if (result.applyStartError)
    setActionError(
      `Answers saved. Apply couldn’t start. ${result.applyStartError}`,
    );
}
