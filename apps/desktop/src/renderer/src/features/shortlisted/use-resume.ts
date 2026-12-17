import type {
  JobDetail,
  JobSelectionInput,
  ResumeCommandOutputs,
  ResumeDraft,
  StoredResume,
} from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";
import { setPendingCloseSave } from "@renderer/pages/job-finder-window-close-guard";

/** How long after the last edit the draft saves itself. */
const SAVE_DELAY_MS = 800;
/** How long after the last edit the preview renders again. */
const PREVIEW_DELAY_MS = 250;

function emptyHistory() {
  return {
    past: [] as ResumeDraft[],
    future: [] as ResumeDraft[],
    typing: null as { field: string; at: number } | null,
  };
}

export type SaveStatus = "saved" | "saving" | "failed";

export function describeError(error: unknown): string {
  return error instanceof Error
    ? error.message.replace(
        /^Error invoking remote method '[^']+': (\w*Error: )?/u,
        "",
      )
    : "Something went wrong.";
}

/**
 * One shortlisted job's resume in the editor: the saved resume, the draft as
 * the person is editing it, autosave, and a live preview of every edit.
 */
export function useResume(jobId: number | null) {
  const [job, setJob] = useState<JobDetail | null>(null);
  const [resume, setResume] = useState<StoredResume | null>(null);
  const [templates, setTemplates] = useState<
    ResumeCommandOutputs["get_resume"]["templates"]
  >([]);
  const [draft, setDraft] = useState<ResumeDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [drawing, setDrawing] = useState<{
    jobId: number;
    draft: ResumeDraft;
    page: { html: string; pageCount: number | null } | null;
    error: string | null;
  } | null>(null);
  const [previewRequest, retryPreview] = useState(0);
  // The last read of this job's resume failed: with nothing shown yet the
  // pane says so in place of the page; over a page already shown it is one
  // line, and the page (and any typing) stays.
  const [loadError, setLoadError] = useState<string | null>(null);
  const latest = useRef({ jobId, resume, draft, dirty });
  const history = useRef(emptyHistory());
  const saving = useRef(new Map<number, Promise<boolean>>());
  const loadSequence = useRef(0);
  const conflicted = useRef(false);
  const unsaved = useRef(
    new Map<number, { resume: StoredResume; draft: ResumeDraft }>(),
  );
  latest.current = { jobId, resume, draft, dirty };
  const shownJob = useRef<number | null>(null);
  const mounted = useRef(true);
  /**
   * Jobs left behind with a conflict the person has not settled: their
   * typing is kept, never written over the newer saved resume, and a close
   * asks about it.
   */
  const conflictedJobs = useRef(new Set<number>());

  // Closing the window is protected while any job still holds typing that
  // is not saved: the one shown, or one left behind (saving, failed, or in
  // conflict). The close saves what it can first and asks about the rest.
  const closeKey = useRef(Symbol("resume-edits")).current;
  const saveForClose = useRef<() => Promise<boolean>>(() =>
    Promise.resolve(true),
  );
  // Once the editor is gone (Job Finder itself unmounted) it registers
  // nothing: left-behind saves still run, but a dead editor never holds a
  // close.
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
      syncCloseProtection();
      return next;
    },
    [syncCloseProtection],
  );

  const load = useCallback(async (id: number) => {
    const sequence = ++loadSequence.current;
    let view: ResumeCommandOutputs["get_resume"];
    try {
      view = await window.nestor.resumes.run("get_resume", { jobId: id });
    } catch (error) {
      if (sequence === loadSequence.current && latest.current.jobId === id)
        setLoadError(describeError(error));
      return;
    }
    if (sequence !== loadSequence.current || latest.current.jobId !== id)
      return;
    setLoadError(null);
    if (saving.current.has(id)) return;
    if (
      latest.current.resume &&
      view.resume &&
      view.resume.updatedAt < latest.current.resume.updatedAt
    )
      return;
    setJob(view.job);
    setTemplates(view.templates);
    const retained = unsaved.current.get(id);
    if (!latest.current.dirty && retained) {
      latest.current = { jobId: id, ...retained, dirty: true };
      setResume(retained.resume);
      setDraft(retained.draft);
      setDirty(true);
    }
    if (latest.current.dirty) {
      if (view.resume?.updatedAt !== latest.current.resume?.updatedAt) {
        conflicted.current = true;
        setSaveStatus("failed");
        setSaveError(
          "The saved resume changed elsewhere. Your typing is kept. Save your edits to replace the saved content, or load the saved resume.",
        );
      }
    } else {
      setResume(view.resume);
      const nextDraft = view.resume?.draft ?? null;
      // A store notification can echo our own save (including normalized
      // whitespace and dates). Keep the exact text being edited and its history.
      const shown = latest.current.draft;
      if (
        shown &&
        nextDraft &&
        (JSON.stringify(shown) === JSON.stringify(nextDraft) ||
          ((history.current.past.length > 0 ||
            history.current.future.length > 0) &&
            view.resume?.updatedAt === latest.current.resume?.updatedAt &&
            JSON.stringify(latest.current.resume?.draft) ===
              JSON.stringify(nextDraft)))
      )
        return;
      history.current = emptyHistory();
      setDrawing(null);
      setDraft(nextDraft);
    }
  }, []);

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
        () => !unsaved.current.has(id),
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

  // A new job starts from what is saved; edits on the job left behind save.
  useEffect(() => {
    const left = shownJob.current;
    shownJob.current = jobId;
    if (left !== null && left !== jobId && unsaved.current.has(left)) {
      if (conflicted.current) conflictedJobs.current.add(left);
      else saveInBackground(left);
    }
    latest.current = { jobId, resume: null, draft: null, dirty: false };
    history.current = emptyHistory();
    setJob(null);
    setResume(null);
    setDraft(null);
    setDirty(false);
    setDrawing(null);
    setLoadError(null);
    setSaveError(null);
    setSaveStatus("saved");
    conflicted.current = false;
    syncCloseProtection();
    if (jobId !== null) void load(jobId);
  }, [jobId, load, saveInBackground, syncCloseProtection]);

  const dirtyWhileHidden = useRef(false);
  const onShownChange = useRef<(() => void) | null>(null);

  /** Something else changed this job: show it, unless the person is typing. */
  const refresh = useCallback(() => {
    dirtyWhileHidden.current = false;
    return latest.current.jobId !== null
      ? load(latest.current.jobId)
      : Promise.resolve();
  }, [load]);

  // Writing finishing, an approval elsewhere or the Assistant's edit.
  // While Shortlisted is kept hidden behind another screen, changes only
  // mark it dirty so zero IPC or preview renders run off-screen.
  useEffect(
    () =>
      window.nestor.jobs.onChange((change) => {
        const id = latest.current.jobId;
        if (id !== null && (change.ids === null || change.ids.includes(id))) {
          if (onShownChange.current) onShownChange.current();
          else dirtyWhileHidden.current = true;
        }
      }),
    [],
  );

  useEffectWhileKeptRouteShown(() => {
    onShownChange.current = () => void refresh();
    if (dirtyWhileHidden.current) void refresh();
    return () => {
      onShownChange.current = null;
    };
  }, [refresh]);

  const save = useCallback(async () => {
    if (conflicted.current) return false;
    const { jobId: id, resume: saved, draft: current } = latest.current;
    if (id === null || !saved || !current) return false;
    const pending = saving.current.get(id);
    if (pending) return pending;
    setSaveStatus("saving");
    const work = async () => {
      try {
        const next = await persist(id, saved, current);
        if (latest.current.jobId !== id) return false;
        setResume(next);
        // Edits made while saving are saved by the next round.
        const finished = latest.current.draft === current;
        latest.current = { ...latest.current, resume: next, dirty: !finished };
        if (finished) setDirty(false);
        setSaveStatus("saved");
        setSaveError(null);
        return finished;
      } catch (error) {
        if (latest.current.jobId !== id) return false;
        setSaveStatus("failed");
        setSaveError(describeError(error));
        conflicted.current = true;
        return false;
      }
    };
    const pendingSave = work();
    saving.current.set(id, pendingSave);
    try {
      return await pendingSave;
    } finally {
      saving.current.delete(id);
    }
  }, [persist]);

  useEffect(() => {
    if (!dirty || saveStatus !== "saved") return;
    const timer = setTimeout(() => void save(), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [dirty, draft, save, saveStatus]);

  // Closing the window saves the shown job's edit (even before the
  // autosave above fires) and every job left behind; only typing that
  // still is not saved afterwards makes the close ask.
  saveForClose.current = async () => {
    const shownDirty = () => mounted.current && latest.current.dirty;
    const shown = latest.current.jobId;
    // A second round saves typing that landed while a save was running.
    for (
      let round = 0;
      round < 2 && shownDirty() && !conflicted.current;
      round++
    )
      await save();
    for (const id of [...unsaved.current.keys()])
      if (!(id === shown && shownDirty())) await saveLeftJob(id);
    syncCloseProtection();
    return unsaved.current.size === 0 && !shownDirty();
  };
  useEffect(() => {
    syncCloseProtection();
  }, [dirty, syncCloseProtection]);

  useEffect(() => {
    if (jobId === null || !draft || latest.current.draft !== draft) return;
    let active = true;
    const isCurrent = () =>
      active &&
      latest.current.jobId === jobId &&
      latest.current.draft === draft;
    const timer = setTimeout(
      () => {
        window.nestor.resumes.preview(jobId, draft).then(
          (next) => {
            if (isCurrent())
              setDrawing({ jobId, draft, page: next, error: null });
          },
          (error: unknown) => {
            if (isCurrent())
              setDrawing({
                jobId,
                draft,
                page: null,
                error: describeError(error),
              });
          },
        );
      },
      latest.current.dirty ? PREVIEW_DELAY_MS : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [jobId, draft, previewRequest]);

  const commitEdit = useCallback(
    (next: ResumeDraft) => {
      if (latest.current.jobId !== null && latest.current.resume)
        unsaved.current.set(latest.current.jobId, {
          resume: latest.current.resume,
          draft: next,
        });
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
        for (const id of selection.except ?? []) pending.delete(id);
        let cursor: string | null = null;
        while (pending.size) {
          const page: ResumeCommandOutputs["list_shortlisted"] =
            await window.nestor.resumes.run("list_shortlisted", {
              ...selection.filter,
              cursor,
              limit: 200,
            });
          for (const row of page.rows)
            if (pending.delete(row.id)) ids.add(row.id);
          cursor = page.nextCursor;
          if (!cursor) break;
        }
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
    if (id === null) return;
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

  return {
    job,
    resume,
    templates,
    draft,
    dirty,
    saveStatus,
    saveError,
    // Local edits leave the last successful paper mounted until the new
    // drawing arrives. Loads of a different draft clear it above.
    preview: drawing?.jobId === jobId && draft ? drawing.page : null,
    previewError:
      drawing?.jobId === jobId && drawing.draft === draft
        ? drawing.error
        : null,
    redraw: () => {
      setDrawing(null);
      retryPreview((n) => n + 1);
    },
    loadError,
    edit,
    undo: history.current.past.length ? () => stepHistory("past") : null,
    redo: history.current.future.length ? () => stepHistory("future") : null,
    flush,
    latestUpdatedAt,
    saveMyEdits,
    loadSaved,
    refresh,
  };
}
