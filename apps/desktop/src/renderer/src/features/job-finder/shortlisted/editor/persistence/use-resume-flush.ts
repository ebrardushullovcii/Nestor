import type { ResumeEditorState } from "../../resume/loading/use-resume-view-state";
import type {
  JobSelectionInput,
  ResumeCommandOutputs,
} from "@nestor/contracts";
import { useCallback } from "react";
import { invalidateResumeCache } from "../../resume/loading/resume-view-cache";
import { emptyHistory } from "./resume-edit-history";

interface ResumeFlushInput {
  saveActions: ResumeEditorState["saveActions"];
  reads: ResumeEditorState["reads"];
  edits: ResumeEditorState["edits"];
  save: () => Promise<boolean>;
  saveLeftJob: (id: number) => Promise<boolean>;
  syncCloseProtection: () => void;
  refresh: () => Promise<void>;
}

export function useResumeFlush({
  saveActions,
  reads,
  edits,
  save,
  saveLeftJob,
  syncCloseProtection,
  refresh,
}: ResumeFlushInput) {
  const { setDirty, setSaveError, setSaveStatus } = saveActions;
  const { latest, displayed } = reads;
  const { unsaved, saving, conflicted, conflictedJobs, history } = edits;

  /** Apply can include an edited job the person has already left. Match
   * only pending drafts, so another job's conflict never blocks this one. */
  const flush = useCallback(
    async (selection?: JobSelectionInput) => {
      const pending = new Set(unsaved.current.keys());
      if (latest.current.dirty && latest.current.jobId !== null)
        pending.add(latest.current.jobId);
      if (pending.size === 0) return;
      const ids = new Set<number>();
      if (!selection) {
        if (latest.current.jobId !== null) ids.add(latest.current.jobId);
      } else if ("ids" in selection) {
        for (const id of selection.ids) if (pending.has(id)) ids.add(id);
      } else {
        await findPendingResumes(selection, pending, ids);
      }
      for (const id of ids) {
        // An earlier autosave can be writing a different draft from the
        // one on screen when Download or Revise is pressed. Let it commit
        // its timestamp before saving the edits that followed it.
        const running = saving.current.get(id);
        if (id === latest.current.jobId && running) await running;
        const saved =
          id === latest.current.jobId
            ? !latest.current.dirty || (await save())
            : await saveLeftJob(id);
        if (!saved || unsaved.current.has(id))
          throw new Error(
            "Resume edits are not saved. Your typing is kept. Save or resolve the edits before continuing.",
          );
      }
    },
    [save, saveLeftJob],
  );

  const saveMyEdits = useCallback(async () => {
    const id = latest.current.jobId;
    if (id === null || displayed.current.job?.id !== id) return;
    const view = await window.nestor.resumes.run("get_resume", { jobId: id });
    if (latest.current.jobId !== id) return;
    latest.current = { ...latest.current, resume: view.resume };
    conflicted.current = false;
    await save();
  }, [save]);

  const loadSaved = useCallback(() => {
    if (latest.current.jobId !== null) {
      unsaved.current.delete(latest.current.jobId);
      conflictedJobs.current.delete(latest.current.jobId);
      invalidateResumeCache([latest.current.jobId]);
    }
    history.current = emptyHistory();
    // An explicit discard must also replace unsaved text when the remote
    // revision is identical to the last one we read.
    latest.current = { ...latest.current, dirty: false };
    conflicted.current = false;
    setDirty(false);
    setSaveError(null);
    setSaveStatus("saved");
    syncCloseProtection();
    void refresh();
  }, [refresh, syncCloseProtection]);

  const latestUpdatedAt = useCallback(
    (id: number): string | undefined =>
      latest.current.jobId === id
        ? latest.current.resume?.updatedAt
        : undefined,
    [],
  );

  return { flush, saveMyEdits, loadSaved, latestUpdatedAt };
}

async function findPendingResumes(
  selection: Extract<JobSelectionInput, { filter: unknown }>,
  pending: Set<number>,
  ids: Set<number>,
) {
  for (const id of selection.except ?? []) pending.delete(id);
  let cursor: string | null = null;
  while (pending.size) {
    const page: ResumeCommandOutputs["list_shortlisted"] =
      await window.nestor.resumes.run("list_shortlisted", {
        ...selection.filter,
        cursor,
        limit: 200,
      });
    for (const row of page.rows) if (pending.delete(row.id)) ids.add(row.id);
    cursor = page.nextCursor;
    if (!cursor) break;
  }
}
