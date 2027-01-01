import type { ResumeEditorState } from "../../resume/loading/use-resume-view-state";
import type { ResumeDraft } from "@nestor/contracts";
import { useCallback } from "react";
import { invalidateResumeCache } from "../../resume/loading/resume-view-cache";
import { SAVE_DELAY_MS } from "../../resume/loading/resume-view-state";

interface ResumeEditHistoryInput {
  documentActions: ResumeEditorState["documentActions"];
  saveActions: ResumeEditorState["saveActions"];
  reads: ResumeEditorState["reads"];
  edits: ResumeEditorState["edits"];
  syncCloseProtection: () => void;
}

export function useResumeEditHistory({
  documentActions,
  saveActions,
  reads,
  edits,
  syncCloseProtection,
}: ResumeEditHistoryInput) {
  const { setDraft } = documentActions;
  const { setDirty } = saveActions;
  const { latest } = reads;
  const { unsaved, history } = edits;

  const commitEdit = useCallback(
    (next: ResumeDraft) => {
      if (latest.current.jobId !== null && latest.current.resume) {
        unsaved.current.set(latest.current.jobId, {
          resume: latest.current.resume,
          draft: next,
        });
        invalidateResumeCache([latest.current.jobId]);
      }
      latest.current = { ...latest.current, draft: next, dirty: true };
      setDraft(next);
      setDirty(true);
      syncCloseProtection();
    },
    [syncCloseProtection],
  );

  // Autosave updates the stored revision, not the undo boundary. A burst
  // of typing in one field is one edit. Buttons and review edits stand alone.
  const edit = useCallback(
    (next: ResumeDraft, field?: string) => {
      const current = latest.current.draft;
      if (!current || next === current) return;
      const stack = history.current;
      const at = Date.now();
      if (
        !field ||
        !stack.typing ||
        stack.typing.field !== field ||
        at - stack.typing.at >= SAVE_DELAY_MS
      ) {
        stack.past.push(current);
        if (stack.past.length > 100) stack.past.shift();
      }
      stack.typing = field ? { field, at } : null;
      stack.future = [];
      commitEdit(next);
    },
    [commitEdit],
  );

  const stepHistory = (direction: "past" | "future") => {
    const current = latest.current.draft;
    if (!current) return;
    const stack = history.current;
    const next = stack[direction].pop();
    if (!next) return;
    stack[direction === "past" ? "future" : "past"].push(current);
    stack.typing = null;
    commitEdit(next);
  };

  return { edit, stepHistory };
}
