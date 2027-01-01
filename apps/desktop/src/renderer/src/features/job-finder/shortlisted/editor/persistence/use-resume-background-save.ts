import type { ResumeEditorState } from "../../resume/loading/use-resume-view-state";
import type { ResumeChangeResult } from "@nestor/contracts";
import type { ResumeDraft, StoredResume } from "@nestor/contracts";
import { useCallback } from "react";

interface ResumeBackgroundSaveInput {
  documentActions: ResumeEditorState["documentActions"];
  reads: ResumeEditorState["reads"];
  edits: ResumeEditorState["edits"];
  persist: (
    id: number,
    saved: StoredResume,
    current: ResumeDraft,
  ) => Promise<ResumeChangeResult>;
  load: (id: number) => Promise<void>;
  syncCloseProtection: () => void;
}

export function useResumeBackgroundSave({
  documentActions,
  reads,
  edits,
  persist,
  load,
  syncCloseProtection,
}: ResumeBackgroundSaveInput) {
  const { setResume } = documentActions;
  const { mounted, latest, displayed } = reads;
  const { saving, unsaved, conflictedJobs } = edits;

  /**
   * Saves the edits left behind on a job the person moved away from before
   * they saved themselves. True once nothing is left unsaved there. A job
   * whose saved resume changed elsewhere keeps its typing for when the
   * person comes back, where the conflict is shown.
   */
  const saveLeftJob = useCallback(
    async (id: number): Promise<boolean> => {
      const running = saving.current.get(id);
      if (running) await running;
      const retained = unsaved.current.get(id);
      if (!retained) return true;
      if (conflictedJobs.current.has(id)) return false;
      const work = persist(id, retained.resume, retained.draft).then(
        (next) => {
          if (
            mounted.current &&
            latest.current.jobId === id &&
            displayed.current.job?.id === id
          ) {
            latest.current = { ...latest.current, resume: next };
            setResume(next);
          }
          return !unsaved.current.has(id);
        },
        () => false,
      );
      saving.current.set(id, work);
      try {
        return await work;
      } finally {
        saving.current.delete(id);
        // Back on that job while it saved: show what is saved now.
        if (mounted.current && latest.current.jobId === id) void load(id);
      }
    },
    [load, persist],
  );

  /**
   * Saves a left-behind job in the background. Close protection stays on
   * until its typing is saved; a failed save keeps it (see
   * `syncCloseProtection`).
   */
  const saveInBackground = useCallback(
    (id: number) => {
      void saveLeftJob(id).finally(syncCloseProtection);
    },
    [saveLeftJob, syncCloseProtection],
  );

  return { saveLeftJob, saveInBackground };
}
