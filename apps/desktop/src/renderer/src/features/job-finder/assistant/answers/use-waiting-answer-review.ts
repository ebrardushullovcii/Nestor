import {
  sameWaitingQuestion,
  waitingQuestionKey,
  type WaitingQuestion,
} from "@nestor/contracts";
import { useEffect, useRef, useState } from "react";
import { describeFailure } from "../../shared/notices/describe-failure";
import { useJobFinderOverlayOwnership } from "../../shared/navigation/job-finder-overlay-ownership";

import type { useAnswerReview } from "./use-answer-review";
import { type SuggestedAnswersPart } from "./use-answer-review";

type Suggestion = SuggestedAnswersPart["suggestions"][number];
function unavailable(row: Suggestion, current: Map<string, WaitingQuestion>) {
  const live = current.get(waitingQuestionKey(row));
  if (!live) return "This role is no longer waiting here.";
  if (live.hasDraft) return "You have a draft. Finish it in Needs you.";
  if (!sameWaitingQuestion(row, live))
    return "This question changed. Review the current version in Needs you.";
  return null;
}

export function useWaitingAnswerReview(
  part: SuggestedAnswersPart,
  reviewState: ReturnType<typeof useAnswerReview>,
) {
  const {
    draft,
    remember,
    failedKey,
    actionError,
    setSelected,
    setActionError,
    setBatches,
  } = reviewState;
  const [open, setOpen] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Map<string, string | null> | null>(
    null,
  );
  const error = [
    typeof actionError === "string" ? actionError : actionError?.message,
    readError,
  ]
    .filter(Boolean)
    .join(" ");
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  const { suggestions } = part;
  const close = () => {
    if (draft.busy.read()) return;
    request.current++;
    setOpen(false);
  };
  useJobFinderOverlayOwnership({ active: open, modal: true, close });

  // Reopen old conversations without resurrecting resolved questions or
  // overwriting a draft. The transaction checks the exact links again.
  async function refresh(afterCommit = false) {
    const revision = ++request.current;
    setReadError(null);
    setReasons(null);
    try {
      const rows = await window.nestor.needsYou.run("read_need_questions", {
        taskIds: [...new Set(suggestions.map((row) => row.taskId))],
      });
      // A commit holds the card busy through this read. Its receipt can
      // still need reconciliation if the dialog was unmounted meanwhile.
      if (!afterCommit && request.current !== revision) return;
      const live = new Map(rows.map((row) => [waitingQuestionKey(row), row]));
      const checked = new Map(
        suggestions.map((row) => [
          waitingQuestionKey(row),
          unavailable(row, live),
        ]),
      );
      const valid = (key: string) => checked.get(key) === null;
      const prior = draft.selected.read();
      const validSelection = new Set([...prior].filter(valid));
      if (validSelection.size !== prior.size) setSelected(validSelection);
      if (!afterCommit && failedKey && !valid(failedKey)) setActionError(null);
      // A partial Undo reports counts only. A role waiting for the exact
      // question again no longer belongs in that save's progress list.
      const receipts = draft.batches.read();
      if (
        receipts.some(
          (batch) => batch.undoId === null && batch.saved.some(valid),
        )
      ) {
        setBatches(
          receipts
            .map((batch) =>
              batch.undoId === null
                ? { ...batch, saved: batch.saved.filter((key) => !valid(key)) }
                : batch,
            )
            .filter((batch) => batch.undoId !== null || batch.saved.length),
        );
      }
      for (const { saved } of receipts)
        for (const key of saved) if (!live.has(key)) checked.delete(key);
      setReasons(checked);
    } catch (reason) {
      if (request.current === revision)
        setReadError(
          describeFailure(reason, { action: "Check waiting questions" })
            .userMessage,
        );
    }
  }
  const review = () => {
    remember();
    setOpen(true);
    void refresh();
  };

  return { open, reasons, readError, error, close, review, refresh };
}
