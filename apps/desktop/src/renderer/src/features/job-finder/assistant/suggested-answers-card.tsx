import { useEffect, useMemo, useRef, useState } from "react";
import {
  sameWaitingQuestion,
  waitingQuestionKey,
  WaitingQuestionSchema,
  type AssistantMessagePart,
  type WaitingQuestion,
} from "@nestor/contracts";
import { Button } from "@renderer/components/ui/button";
import { Dialog } from "@renderer/components/ui/dialog";
import {
  groupSuggestions,
  SuggestedAnswerReview,
} from "./suggested-answer-review";
import { reviewedAnswerError } from "@renderer/features/needs-you/reviewed-answer-error";
import {
  AnswerProgress,
  type AnswerRecipient,
} from "@renderer/features/needs-you/answer-progress";
import { useJobFinderOverlayOwnership } from "../lib/job-finder-overlay-ownership";
import { useDraftField } from "../components/opening-draft";
import { useAnswerDraft } from "./suggested-answer-draft";
import { ReviewStorageWarning, type ReviewAddress } from "./card-review";
import { describeFailure } from "../lib/describe-failure";

type Card = Extract<AssistantMessagePart, { type: "suggested_answers" }>;
type Suggestion = Card["suggestions"][number];

function unavailable(row: Suggestion, current: Map<string, WaitingQuestion>) {
  const live = current.get(waitingQuestionKey(row));
  if (!live) return "This role is no longer waiting here.";
  if (live.hasDraft) return "You have a draft. Finish it in Needs you.";
  if (!sameWaitingQuestion(row, live))
    return "This question changed. Review the current version in Needs you.";
  return null;
}

export function SuggestedAnswersCard({
  part,
  address,
  cardId,
}: {
  part: Card;
  address?: ReviewAddress;
  cardId?: string;
}) {
  const { draft, remember } = useAnswerDraft(part, address, cardId);
  const [selected, setSelected] = useDraftField(draft.selected);
  const [edits, setEdits] = useDraftField(draft.edits);
  const [batches, setBatches] = useDraftField(draft.batches);
  const [busy, setBusy] = useDraftField(draft.busy);
  const [notice, setNotice] = useDraftField(draft.notice);
  const [actionError, setActionError] = useDraftField(draft.error);
  const [open, setOpen] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Map<string, string | null> | null>(
    null,
  );
  const failedEditor = useRef<HTMLElement>(null);
  const failedKey =
    typeof actionError === "string" ? undefined : actionError?.key;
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
  const { groups, groupFor } = useMemo(
    () => groupSuggestions(suggestions),
    [suggestions],
  );
  const answerFor = (row: Suggestion) => {
    const key = waitingQuestionKey(row);
    return edits.get(key) ?? edits.get(groupFor.get(key)!) ?? row.answer;
  };
  const eligible = reasons
    ? suggestions.filter((row) => reasons.get(waitingQuestionKey(row)) === null)
    : [];
  const picked = eligible.filter((row) =>
    selected.has(waitingQuestionKey(row)),
  );
  const undoId = batches.findLast((batch) => batch.undoId !== null)?.undoId;
  const recipients = useMemo(() => {
    const savedKeys = new Set(batches.flatMap((batch) => batch.saved));
    const roles = new Map<number, AnswerRecipient>();
    for (const row of suggestions) {
      if (savedKeys.has(waitingQuestionKey(row)))
        roles.set(row.applicationId, {
          id: row.applicationId,
          jobId: row.jobId,
          company: row.company,
          title: [row.title, row.location, `#${row.applicationId}`]
            .filter(Boolean)
            .join(" · "),
        });
    }
    return [...roles.values()];
  }, [batches, suggestions]);
  const finished = reasons !== null && eligible.length === 0;

  async function commit(undo: boolean) {
    if (draft.busy.read()) return;
    remember();
    setBusy(true);
    setNotice(null);
    setActionError(null);
    try {
      if (undo && undoId) {
        const result = await window.nestor.needsYou.triage(
          "undo_needs_you_bulk",
          { undoId },
        );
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
      } else if (!undo && picked.length) {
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
          variant="outline"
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
                <Button variant="outline" disabled={busy} onClick={review}>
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
                      (!edits.has(failedKey) &&
                        key === groupFor.get(failedKey)))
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
        ) : !readError ? (
          <p role="status">Checking which roles still need answers…</p>
        ) : null}
      </Dialog>
    </section>
  );
}
