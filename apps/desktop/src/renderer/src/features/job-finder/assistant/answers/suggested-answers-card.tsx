import { Button } from "@renderer/components/ui/button";
import { AnswerProgress } from "../../needs-you/progress/answer-progress";
import { ReviewStorageWarning, type ReviewAddress } from "./card-review";

import { makeReviewedAnswerCommit } from "./reviewed-answer-commit";
import { SuggestedAnswersDialog } from "./suggested-answers-dialog";
import {
  useAnswerReview,
  useReviewedAnswers,
  type SuggestedAnswersPart,
} from "./use-answer-review";
import { useWaitingAnswerReview } from "./use-waiting-answer-review";

export function SuggestedAnswersCard({
  part,
  address,
  cardId,
}: {
  part: SuggestedAnswersPart;
  address?: ReviewAddress;
  cardId?: string;
}) {
  const reviewState = useAnswerReview(part, address, cardId);
  const waiting = useWaitingAnswerReview(part, reviewState);
  const answers = useReviewedAnswers(part, reviewState, waiting.reasons);
  const { suggestions } = part;
  const { draft, selected, edits, batches, notice, busy, setBatches } =
    reviewState;
  const { open, error, review } = waiting;
  const { undoId, finished, eligible, recipients } = answers;
  const commit = makeReviewedAnswerCommit(
    reviewState,
    answers,
    waiting.refresh,
  );
  const summary = (
    <>
      {notice && (
        <p className="break-words text-sm" role="status">
          {notice}
        </p>
      )}
      {draft.storage && (
        <ReviewStorageWarning
          storage={draft.storage}
          savedHint={
            !open && (selected.size > 0 || (edits.size > 0 && !batches.length))
              ? "Draft saved on this device. Reopen to check which roles still need answers."
              : undefined
          }
        />
      )}
    </>
  );
  const undo = undoId ? (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={busy}
      onClick={() => void commit(true)}
    >
      Undo
    </Button>
  ) : null;
  return (
    <section
      data-suggested-answers
      className="grid min-w-0 gap-2 rounded-(--radius-panel) border border-(--surface-panel-border) p-3"
    >
      <h4 className="font-medium">Suggested answers</h4>
      {!finished && (
        <p className="text-sm text-foreground-muted">
          Check the source, edit the wording and choose which roles to continue.
        </p>
      )}
      {!open && summary}
      {!open && (
        <AnswerProgress
          recipients={recipients}
          defaultExpanded={finished}
          onDismiss={() =>
            setBatches((prior) =>
              prior
                .filter((batch) => batch.undoId !== null)
                .map((batch) => ({ ...batch, saved: [] })),
            )
          }
        />
      )}
      {!open && error ? (
        <p className="break-words text-sm text-danger" role="alert">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="soft"
          aria-haspopup="dialog"
          disabled={busy}
          onClick={review}
        >
          {finished
            ? "Check again"
            : `Review ${eligible.length || suggestions.length} ${(eligible.length || suggestions.length) === 1 ? "answer" : "answers"}`}
        </Button>
        {!open && undo}
      </div>

      <SuggestedAnswersDialog
        waiting={waiting}
        answers={answers}
        reviewState={reviewState}
        controls={{ summary, undo, commit }}
      />
    </section>
  );
}
