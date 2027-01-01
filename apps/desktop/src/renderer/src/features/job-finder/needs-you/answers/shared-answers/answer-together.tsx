import { type WaitingQuestion } from "@nestor/contracts";
import { Dialog } from "@renderer/components/ui/dialog";
import { useEffect, useRef, useState } from "react";
import { useJobFinderOverlayOwnership } from "../../../shared/navigation/job-finder-overlay-ownership";
import type { AnswerRecipient } from "../../progress/answer-progress";
import { AnswerTogetherFooter } from "./answer-together-footer";
import { AnswerTogetherQuestions } from "./answer-together-questions";
import { prepareTogetherAnswers } from "./prepare-together-answers";
import type { reviewedAnswerError } from "../reviewed-answer-error";
import { describeError } from "../../task/task-answer-copy";
import { useUndoableAction } from "../../workbench/use-triage";

type Props = {
  taskIds: number[];
  formText?: string | undefined;
  refresh: () => Promise<void>;
  onClose: () => void;
  onSaved: (recipients: AnswerRecipient[], undoId: number | null) => void;
  onUndo: ((undoId: number) => void) | undefined;
};

/** The person chooses which differently worded questions share a reply.
 * Commit only the task and application pairs displayed in this review. */
export function AnswerTogether({
  taskIds,
  formText,
  refresh,
  onClose,
  onSaved,
  onUndo,
}: Props) {
  const [rows, setRows] = useState<WaitingQuestion[]>();
  const [excluded, setExcluded] = useState(new Set<string>());
  const [answer, setAnswer] = useState("");
  const [edits, setEdits] = useState(new Map<string, string>());
  const [error, setError] = useState<ReturnType<typeof reviewedAnswerError>>();
  const [focus, setFocus] = useState<{ key: string }>();
  const editor = useRef<HTMLElement>(null);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const undoable = useUndoableAction(refresh, onUndo);
  const close = () => {
    if (!busy) onClose();
  };
  useJobFinderOverlayOwnership({ active: true, modal: true, close });
  useEffect(() => {
    let current = true;
    setError(undefined);
    void window.nestor.needsYou.run("read_need_questions", { taskIds }).then(
      (questions) => {
        if (current) setRows(questions.filter((q) => !q.hasDraft));
      },
      (reason: unknown) => {
        if (current) setError(describeError(reason));
      },
    );
    return () => {
      current = false;
    };
  }, [taskIds, retry]);

  useEffect(() => {
    if (focus) editor.current?.focus();
  }, [focus]);

  const {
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
  } = prepareTogetherAnswers({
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
  });
  return (
    <Dialog
      open
      size="lg"
      title="Answer together"
      description="Only checked questions are answered. Profile and saved answers stay unchanged. Apply may send automatically, depending on your settings."
      onClose={close}
      footer={
        <AnswerTogetherFooter
          error={error}
          rows={rows}
          shared={shared}
          chosen={chosen}
          busy={busy}
          editSeparately={editSeparately}
          onClose={onClose}
          setRetry={setRetry}
          answers={answers}
          save={save}
        />
      }
    >
      {!rows && !error && <p role="status">Checking the selected questions…</p>}
      {rows && !rows.length && (
        <p>No selected questions are still waiting without a draft.</p>
      )}
      {rows && rows.length > 0 && (
        <AnswerTogetherQuestions
          formText={formText}
          commonPrompt={commonPrompt}
          lead={lead}
          count={count}
          answer={answer}
          setAnswer={setAnswer}
          setError={setError}
          busy={busy}
          rows={rows}
          roleLabels={roleLabels}
          edits={edits}
          excluded={excluded}
          setExcluded={setExcluded}
          editSeparately={editSeparately}
          edit={edit}
          focus={focus}
          editor={editor}
        />
      )}
    </Dialog>
  );
}
