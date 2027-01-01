import type { ResumeEditorState } from "./use-resume-view-state";
import { useCallback, useEffect } from "react";
import { useEffectWhileKeptRouteShown } from "../../../shared/layout/kept-route-visibility";
import { setPendingCloseSave } from "@renderer/pages/job-finder-window-close-guard";
import { emptyHistory } from "../../editor/persistence/resume-edit-history";
import {
  readResumeCache,
  affectsShortlistedResumes,
  invalidateResumeCache,
} from "./resume-view-cache";
import type { DrawingState } from "./resume-view-state";

interface ResumeJobLifecycleInput {
  documentActions: ResumeEditorState["documentActions"];
  saveActions: ResumeEditorState["saveActions"];
  reads: ResumeEditorState["reads"];
  edits: ResumeEditorState["edits"];
  saveInBackground: (id: number) => void;
  jobId: number | null;
  syncCloseProtection: () => void;
  load: (id: number) => Promise<void>;
}

export function useResumeJobLifecycle({
  documentActions,
  saveActions,
  reads,
  edits,
  saveInBackground,
  jobId,
  syncCloseProtection,
  load,
}: ResumeJobLifecycleInput) {
  const {
    setLoadError,
    setJob,
    setTemplates,
    setResume,
    setDraft,
    setDrawing,
    setStopReason,
  } = documentActions;
  const { setDirty, setSaveError, setSaveStatus } = saveActions;
  const {
    mounted,
    shownJob,
    dirtyWhileHidden,
    loadSequence,
    latest,
    displayed,
    onShownChange,
  } = reads;
  const { conflicted, conflictedJobs, unsaved, closeKey, history, saving } =
    edits;

  // Unmounting saves every edit still waiting for its autosave, except one
  // in conflict, and drops this editor's close protection.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (conflicted.current && shownJob.current !== null)
        conflictedJobs.current.add(shownJob.current);
      for (const id of [...unsaved.current.keys()])
        if (!conflictedJobs.current.has(id)) saveInBackground(id);
      setPendingCloseSave(closeKey, null);
    };
  }, [closeKey, saveInBackground]);

  // A new job starts from its cached clean view (while the store verifies
  // freshness) or keeps the previous job steady on screen until load()
  // finishes with both the resume and its rendered preview; edits on the job
  // left behind save in the background. Running in `useEffect` (post-paint)
  // ensures clicking a row paints the left-list highlight on Frame 0 before
  // any right-pane swap or IPC work runs.
  useEffect(() => {
    mounted.current = true;
    const left = shownJob.current;
    shownJob.current = jobId;
    if (left !== null && left !== jobId && unsaved.current.has(left)) {
      if (conflicted.current) conflictedJobs.current.add(left);
      else saveInBackground(left);
    }
    history.current = emptyHistory();
    conflicted.current = false;
    dirtyWhileHidden.current = false;
    setDirty((current) => (current ? false : current));
    setLoadError((current) => (current !== null ? null : current));
    setSaveError((current) => (current !== null ? null : current));
    setSaveStatus((current) => (current !== "saved" ? "saved" : current));

    if (jobId === null) {
      loadSequence.current += 1;
      latest.current = { jobId: null, resume: null, draft: null, dirty: false };
      displayed.current = {
        job: null,
        templates: [],
        drawing: null,
        stopReason: null,
      };
      setJob(null);
      setTemplates([]);
      setResume(null);
      setDraft(null);
      setDrawing(null);
      setStopReason(null);
      syncCloseProtection();
      return;
    }

    const cached =
      !unsaved.current.has(jobId) && !saving.current.has(jobId)
        ? readResumeCache(jobId)
        : undefined;
    if (cached) {
      const cachedDrawing: DrawingState | null =
        cached.draft && cached.page
          ? {
              jobId,
              draft: cached.draft,
              page: cached.page,
              error: null,
            }
          : null;
      latest.current = {
        jobId,
        resume: cached.resume,
        draft: cached.draft,
        dirty: false,
      };
      displayed.current = {
        job: cached.job,
        templates: cached.templates,
        drawing: cachedDrawing,
        stopReason: cached.stopReason,
      };
      setJob(cached.job);
      setTemplates(cached.templates);
      setResume(cached.resume);
      setDraft(cached.draft);
      setDrawing(cachedDrawing);
      setStopReason(cached.stopReason);
      syncCloseProtection();
      void load(jobId);
      return;
    }

    latest.current = { jobId, resume: null, draft: null, dirty: false };
    syncCloseProtection();
    void load(jobId);
  }, [jobId, load, saveInBackground, syncCloseProtection]);

  /** Something else changed this job: show it, unless the person is typing. */
  const refresh = useCallback(() => {
    dirtyWhileHidden.current = false;
    return latest.current.jobId !== null
      ? load(latest.current.jobId)
      : Promise.resolve();
  }, [load]);

  useResumeSourceChanges(reads);

  useEffectWhileKeptRouteShown(() => {
    onShownChange.current = () => void refresh();
    if (dirtyWhileHidden.current) void refresh();
    return () => {
      onShownChange.current = null;
    };
  }, [refresh]);

  return { refresh };
}

function useResumeSourceChanges({
  latest,
  onShownChange,
  dirtyWhileHidden,
}: ResumeEditorState["reads"]) {
  // Writing finishing, an approval elsewhere or the Assistant's edit.
  // While Shortlisted is kept hidden behind another screen, changes only
  // mark it dirty so zero IPC or preview renders run off-screen.
  useEffect(
    () =>
      window.nestor.jobs.onChange((change) => {
        if (!affectsShortlistedResumes(change)) return;
        invalidateResumeCache(change.ids);
        const id = latest.current.jobId;
        if (id !== null && (change.ids === null || change.ids.includes(id))) {
          if (onShownChange.current) onShownChange.current();
          else dirtyWhileHidden.current = true;
        }
      }),
    [],
  );

  useEffect(() => {
    const jobFinder = (
      window.nestor as Partial<typeof window.nestor> | undefined
    )?.jobFinder;
    if (!jobFinder?.onApplicationsChange) return undefined;
    return jobFinder.onApplicationsChange((change) => {
      // Heard above already, so the open resume is read once, not twice.
      if (affectsShortlistedResumes(change)) return;
      invalidateResumeCache(change.ids);
      const id = latest.current.jobId;
      if (id !== null && (change.ids === null || change.ids.includes(id))) {
        if (onShownChange.current) onShownChange.current();
        else dirtyWhileHidden.current = true;
      }
    });
  }, []);
}
