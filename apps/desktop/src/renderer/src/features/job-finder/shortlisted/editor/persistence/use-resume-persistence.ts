import type { ResumeEditorState } from "../../resume/loading/use-resume-view-state";
import type { ResumeDraft, StoredResume } from "@nestor/contracts";
import { useCallback } from "react";
import { setPendingCloseSave } from "@renderer/pages/job-finder-window-close-guard";
import { invalidateResumeCache } from "../../resume/loading/resume-view-cache";

interface ResumePersistenceInput {
  reads: ResumeEditorState["reads"];
  edits: ResumeEditorState["edits"];
}

export function useResumePersistence({ reads, edits }: ResumePersistenceInput) {
  const { mounted, latest } = reads;
  const { unsaved, closeKey, saveForClose, conflictedJobs } = edits;

  const syncCloseProtection = useCallback(() => {
    const unsavedTyping =
      mounted.current && (unsaved.current.size > 0 || latest.current.dirty);
    setPendingCloseSave(
      closeKey,
      unsavedTyping ? () => saveForClose.current() : null,
    );
  }, [closeKey]);

  /** Writes one job's draft; keeps the unsaved copy current either way. */
  const persist = useCallback(
    async (id: number, saved: StoredResume, current: ResumeDraft) => {
      const next = await window.nestor.resumes.run("save_resume", {
        jobId: id,
        draft: current,
        expectedUpdatedAt: saved.updatedAt,
        allowRemoval: true,
      });
      const retained = unsaved.current.get(id);
      if (retained?.draft === current) unsaved.current.delete(id);
      else if (retained) unsaved.current.set(id, { ...retained, resume: next });
      conflictedJobs.current.delete(id);
      invalidateResumeCache([id]);
      syncCloseProtection();
      return next;
    },
    [syncCloseProtection],
  );

  return { syncCloseProtection, persist };
}
