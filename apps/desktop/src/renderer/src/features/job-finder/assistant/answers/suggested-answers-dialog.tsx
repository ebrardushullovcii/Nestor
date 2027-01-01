import { waitingQuestionKey } from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import { AnswerProgress } from "../../needs-you/progress/answer-progress";
import { SuggestedAnswerReview } from "./suggested-answer-review";

import type { ReactNode } from "react";
import type { makeReviewedAnswerCommit } from "./reviewed-answer-commit";
import type { useAnswerReview, useReviewedAnswers } from "./use-answer-review";
import type { useWaitingAnswerReview } from "./use-waiting-answer-review";

export function SuggestedAnswersDialog({
  waiting,
  answers,
  reviewState,
  controls,
}: {
  waiting: ReturnType<typeof useWaitingAnswerReview>;
  answers: ReturnType<typeof useReviewedAnswers>;
  reviewState: ReturnType<typeof useAnswerReview>;
  controls: {
    summary: ReactNode;
    undo: ReactNode;
    commit: ReturnType<typeof makeReviewedAnswerCommit>;
  };
}) {
  const { open, close, error, readError, review, reasons } = waiting;
  const { finished, picked, answerFor, recipients } = answers;
  const { failedKey, failedEditor, notice, busy } = reviewState;
  const { summary, undo, commit } = controls;
  return (
    <Dialog
      open={open}
      onClose={close}
      size="lg"
      title="Review suggested answers"
      description={
        finished
          ? "Your profile and reusable answers are unchanged."
          : "Only selected roles get these answers. Your profile and saved answers stay the same. Apply may send automatically, depending on your settings."
      }
      footer={
        <div className="grid w-full gap-2">
          {summary}
          {error ? (
            <div className="text-sm text-danger" role="alert">
              <p className="max-h-24 overflow-y-auto break-words">{error}</p>
              {failedKey && reasons?.get(failedKey) === null && (
                <Button
                  type="button"
                  size="sm"
                  variant="link"
                  onClick={() => failedEditor.current?.focus()}
                >
                  Show answer
                </Button>
              )}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {undo}
            <Button
              disabled={busy}
              variant={finished ? "primary" : "ghost"}
              onClick={close}
            >
              {notice || finished ? "Done" : "Cancel"}
            </Button>
            {readError ? (
              <Button variant="soft" disabled={busy} onClick={review}>
                Retry
              </Button>
            ) : null}
            {!finished && (
              <Button
                disabled={
                  busy ||
                  !picked.length ||
                  picked.some((row) => !answerFor(row).trim())
                }
                onClick={() => void commit(false)}
              >
                Save and continue{picked.length ? ` (${picked.length})` : ""}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <AnswerProgress
        recipients={recipients}
        defaultExpanded={finished}
        onLeave={close}
      />

      {reasons ? (
        <AnswerReviewGroups
          reasons={reasons}
          answers={answers}
          reviewState={reviewState}
        />
      ) : !readError ? (
        <p role="status">Checking which roles still need answers…</p>
      ) : null}
    </Dialog>
  );
}
function AnswerReviewGroups({
  reasons,
  answers,
  reviewState,
}: {
  reasons: Map<string, string | null>;
  answers: ReturnType<typeof useReviewedAnswers>;
  reviewState: ReturnType<typeof useAnswerReview>;
}) {
  const { eligible, picked, groups, groupFor } = answers;
  const {
    selected,
    edits,
    busy,
    failedKey,
    failedEditor,
    setActionError,
    setSelected,
    setEdits,
  } = reviewState;
  return (
    <div className="grid min-w-0 gap-3">
      {eligible.length > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-foreground-muted">
            {picked.length} of {eligible.length} selected
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              const clear = picked.length === eligible.length;
              if (clear && failedKey) setActionError(null);
              setSelected(
                new Set(clear ? [] : eligible.map(waitingQuestionKey)),
              );
            }}
          >
            {picked.length === eligible.length
              ? "Clear selection"
              : "Select all"}
          </Button>
        </div>
      )}
      {groups.map((group) => (
        <SuggestedAnswerReview
          key={group.key}
          group={group}
          reasons={reasons}
          selected={selected}
          edits={edits}
          disabled={busy}
          failedKey={failedKey}
          failedEditor={failedEditor}
          onSelect={(key, on) => {
            if (key === failedKey && !on) setActionError(null);
            setSelected((previous) => {
              const next = new Set(previous);
              if (on) next.add(key);
              else next.delete(key);
              return next;
            });
          }}
          onEdit={(key, answer) => {
            if (
              failedKey &&
              (key === failedKey ||
                (!edits.has(failedKey) && key === groupFor.get(failedKey)))
            )
              setActionError(null);
            setEdits((previous) => {
              const next = new Map(previous);
              if (answer === undefined) next.delete(key);
              else next.set(key, answer);
              return next;
            });
          }}
        />
      ))}
    </div>
  );
}
