import type {
  JobChange,
  JobDetail,
  JobSelectionInput,
  ResumeCommandOutputs,
  ResumeDraft,
  ResumePreviewResult,
  StoredResume,
} from "@nestor/contracts";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";
import { setPendingCloseSave } from "@renderer/pages/job-finder-window-close-guard";
import { applyFailureLine } from "../applications/apply-failure";
import type { StopReason, StopState } from "./application-stop-reason";

/** How long after the last edit the draft saves itself. */
const SAVE_DELAY_MS = 800;
/** How long after the last edit the preview renders again. */
const PREVIEW_DELAY_MS = 250;
/** Bounded cache of recently viewed clean saved resumes for instant switches. */
const MAX_CACHE = 24;
const CONFLICT_ERROR =
  "The saved resume changed elsewhere. Your typing is kept. Save your edits to replace the saved content, or load the saved resume.";

type ResumeTemplates = ResumeCommandOutputs["get_resume"]["templates"];

interface DrawingState {
  jobId: number;
  draft: ResumeDraft;
  page: ResumePreviewResult | null;
  error: string | null;
}

interface CachedResumeView {
  job: JobDetail;
  resume: StoredResume | null;
  templates: ResumeTemplates;
  draft: ResumeDraft | null;
  page: ResumePreviewResult | null;
  stopReason: StopReason | null;
}

function toStopState(state: string): StopState | null {
  return state === "stopped" || state === "skipped" || state === "failed"
    ? state
    : null;
}

function sameStopReason(
  a: StopReason | null,
  b: StopReason | null,
): boolean {
  return (
    a === b ||
    (a !== null && b !== null && a.state === b.state && a.text === b.text)
  );
}

/** Reads any stopped/skipped/failed application reason alongside the resume so
 * notices commit in the exact same frame as the title and preview paper. */
async function loadStopReason(jobId: number): Promise<StopReason | null> {
  const api = (window.nestor as Partial<typeof window.nestor> | undefined)
    ?.jobFinder;
  if (!api?.applicationsForJobs) return null;
  try {
    const [row] = await api.applicationsForJobs({ jobIds: [jobId] });
    const rowState = row ? toStopState(row.state) : null;
    if (!row || !rowState) return null;
    try {
      const record = await api.getApplicationDetails({ id: row.id });
      if (record) {
        const recordState = toStopState(record.application.state);
        if (!recordState) return null;
        return {
          state: recordState,
          text:
            record.summary?.trim() ||
            applyFailureLine(
              record.detail?.trim() || record.application.error || row.error,
            ),
        };
      }
    } catch {
      // Fall back to the row's recorded error when application details fail.
    }
    return { state: rowState, text: applyFailureLine(row.error) };
  } catch {
    return null;
  }
}

const resumeCache = new Map<number, CachedResumeView>();
let cacheGeneration = 0;
const prefetching = new Set<number>();

function readResumeCache(jobId: number): CachedResumeView | undefined {
  const entry = resumeCache.get(jobId);
  if (!entry) return undefined;
  // Refresh LRU recency.
  resumeCache.delete(jobId);
  resumeCache.set(jobId, entry);
  return entry;
}

function writeResumeCache(jobId: number, entry: CachedResumeView): void {
  resumeCache.delete(jobId);
  resumeCache.set(jobId, entry);
  while (resumeCache.size > MAX_CACHE) {
    const oldest = resumeCache.keys().next().value;
    if (oldest === undefined) break;
    resumeCache.delete(oldest);
  }
}

function invalidateResumeCache(ids: readonly number[] | null): void {
  cacheGeneration += 1;
  if (ids === null) {
    resumeCache.clear();
    return;
  }
  for (const id of ids) resumeCache.delete(id);
}

const PREFETCH_IDLE_DELAY_MS = 60;

const RESUME_RELEVANT_CAUSES = new Set<JobChange["cause"]>([
  "resume",
  "stage",
  "move",
  "undo",
  "application",
  "application_fit",
  "fit",
  "profile",
  "settings",
]);

function affectsShortlistedResumes(change: JobChange): boolean {
  if (!RESUME_RELEVANT_CAUSES.has(change.cause)) return false;
  if (
    (change.cause === "fit" || change.cause === "move") &&
    change.stages.length > 0 &&
    !change.stages.includes("shortlisted") &&
    !change.stages.includes("resume")
  ) {
    return false;
  }
  return true;
}

async function prefetchOneResume(jobId: number): Promise<void> {
  if (resumeCache.has(jobId) || prefetching.has(jobId)) return;
  const resumesApi = (
    window.nestor as Partial<typeof window.nestor> | undefined
  )?.resumes;
  if (!resumesApi?.run || !resumesApi.preview) return;
  const generation = cacheGeneration;
  prefetching.add(jobId);
  try {
    const [view, stopReason] = await Promise.all([
      resumesApi.run("get_resume", { jobId }),
      loadStopReason(jobId),
    ]);
    if (generation !== cacheGeneration) return;
    const nextDraft = view.resume?.draft ?? null;
    if (nextDraft === null) {
      writeResumeCache(jobId, {
        job: view.job,
        resume: view.resume,
        templates: view.templates,
        draft: null,
        page: null,
        stopReason,
      });
      return;
    }
    const drawing = await renderPreview(jobId, nextDraft);
    if (generation !== cacheGeneration || !drawing || drawing.page === null)
      return;
    writeResumeCache(jobId, {
      job: view.job,
      resume: view.resume,
      templates: view.templates,
      draft: nextDraft,
      page: drawing.page,
      stopReason,
    });
  } catch {
    // Opportunistic warm-up: real selection handles errors visibly.
  } finally {
    prefetching.delete(jobId);
  }
}

/**
 * Warms `resumeCache` on idle for the first 5 visible Shortlisted rows and the
 * immediate neighbors of `activeId` so switching rows hits cache with zero IPC
 * wait. Runs only while Shortlisted is the shown kept route.
 */
export function usePrefetchResumes(
  rows: readonly { id: number }[],
  activeId: number | null,
  enabled: boolean,
): void {
  const candidates: number[] = [];
  const seen = new Set<number>();
  const add = (id: number | undefined) => {
    if (id === undefined || id === activeId || seen.has(id)) return;
    seen.add(id);
    candidates.push(id);
  };
  if (enabled && rows.length > 0) {
    const activeIndex =
      activeId === null ? -1 : rows.findIndex((row) => row.id === activeId);
    if (activeIndex >= 0) {
      add(rows[activeIndex + 1]?.id);
      add(rows[activeIndex - 1]?.id);
      add(rows[activeIndex + 2]?.id);
    }
    for (let i = 0; i < Math.min(5, rows.length); i++) {
      add(rows[i]?.id);
    }
  }
  const key = candidates.join(",");

  useEffectWhileKeptRouteShown(() => {
    if (!key) return undefined;
    const ids = key.split(",").map(Number);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void (async () => {
        for (const id of ids) {
          if (cancelled) return;
          await prefetchOneResume(id);
        }
      })();
    }, PREFETCH_IDLE_DELAY_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [key]);
}

function reuseDrawing(
  current: DrawingState | null,
  jobId: number,
  isSwitchingJob: boolean,
  draft: ResumeDraft,
): DrawingState | null {
  if (
    isSwitchingJob ||
    !current ||
    current.jobId !== jobId ||
    current.page === null ||
    (current.draft !== draft &&
      JSON.stringify(current.draft) !== JSON.stringify(draft))
  )
    return null;
  return { jobId, draft, page: current.page, error: null };
}

function isSupersededPreviewError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "AbortError" ||
      /Resume preview was superseded\./iu.test(error.message))
  );
}

async function renderPreview(
  jobId: number,
  draft: ResumeDraft,
): Promise<DrawingState | null> {
  try {
    const page = await window.nestor.resumes.preview(jobId, draft);
    return { jobId, draft, page, error: null };
  } catch (error) {
    if (isSupersededPreviewError(error)) return null;
    return { jobId, draft, page: null, error: describeError(error) };
  }
}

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
  const [templates, setTemplates] = useState<ResumeTemplates>([]);
  const [draft, setDraft] = useState<ResumeDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [drawing, setDrawing] = useState<DrawingState | null>(null);
  const [stopReason, setStopReason] = useState<StopReason | null>(null);
  const [previewRequest, retryPreview] = useState(0);
  // The last read of this job's resume failed: with nothing shown yet the
  // pane says so in place of the page; over a page already shown it is one
  // line, and the page (and any typing) stays.
  const [loadError, setLoadError] = useState<string | null>(null);
  const stateMatchesJob = jobId !== null && job?.id === jobId;
  const latest = useRef({
    jobId,
    resume: stateMatchesJob ? resume : null,
    draft: stateMatchesJob ? draft : null,
    dirty: stateMatchesJob ? dirty : false,
  });
  const displayed = useRef<{
    job: JobDetail | null;
    templates: ResumeTemplates;
    drawing: DrawingState | null;
    stopReason: StopReason | null;
  }>({ job, templates, drawing, stopReason });
  const history = useRef(emptyHistory());
  const saving = useRef(new Map<number, Promise<boolean>>());
  const loadSequence = useRef(0);
  const conflicted = useRef(false);
  const dirtyWhileHidden = useRef(false);
  const onShownChange = useRef<(() => void) | null>(null);
  const unsaved = useRef(
    new Map<number, { resume: StoredResume; draft: ResumeDraft }>(),
  );
  latest.current = {
    jobId,
    resume: stateMatchesJob ? resume : null,
    draft: stateMatchesJob ? draft : null,
    dirty: stateMatchesJob ? dirty : false,
  };
  displayed.current = { job, templates, drawing, stopReason };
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
      invalidateResumeCache([id]);
      syncCloseProtection();
      return next;
    },
    [syncCloseProtection],
  );

  const load = useCallback(async (id: number) => {
    const sequence = ++loadSequence.current;
    const stopReasonPromise = loadStopReason(id);
    let view: ResumeCommandOutputs["get_resume"];
    try {
      view = await window.nestor.resumes.run("get_resume", { jobId: id });
    } catch (error) {
      if (sequence === loadSequence.current && latest.current.jobId === id) {
        if (displayed.current.job?.id !== id) {
          history.current = emptyHistory();
          conflicted.current = false;
          latest.current = {
            jobId: id,
            resume: null,
            draft: null,
            dirty: false,
          };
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
          setDirty(false);
          setDrawing(null);
          setStopReason(null);
          setSaveError(null);
          setSaveStatus("saved");
        }
        setLoadError(describeError(error));
      }
      return;
    }
    if (sequence !== loadSequence.current || latest.current.jobId !== id)
      return;
    if (saving.current.has(id)) {
      setLoadError(null);
      return;
    }
    if (
      latest.current.resume &&
      view.resume &&
      view.resume.updatedAt < latest.current.resume.updatedAt
    ) {
      setLoadError(null);
      return;
    }

    const retained = unsaved.current.get(id);
    const isSwitchingJob = displayed.current.job?.id !== id;
    const commitStopReason = (nextStopReason: StopReason | null) =>
      setStopReason((current) =>
        sameStopReason(current, nextStopReason) ? current : nextStopReason,
      );
    const applyDirtyView = (nextStopReason: StopReason | null) => {
      displayed.current = {
        ...displayed.current,
        job: view.job,
        templates: view.templates,
        stopReason: nextStopReason,
      };
      setLoadError(null);
      setJob(view.job);
      setTemplates(view.templates);
      commitStopReason(nextStopReason);
      if (view.resume?.updatedAt !== latest.current.resume?.updatedAt) {
        conflicted.current = true;
        setSaveStatus("failed");
        setSaveError(CONFLICT_ERROR);
      }
    };

    if (!latest.current.dirty && retained) {
      const [nextDrawing, nextStopReason] = await Promise.all([
        reuseDrawing(
          displayed.current.drawing,
          id,
          isSwitchingJob,
          retained.draft,
        ) ?? renderPreview(id, retained.draft),
        stopReasonPromise,
      ]);
      if (
        !mounted.current ||
        sequence !== loadSequence.current ||
        latest.current.jobId !== id ||
        saving.current.has(id) ||
        unsaved.current.get(id) !== retained
      )
        return;
      const hasConflict =
        view.resume?.updatedAt !== retained.resume.updatedAt;
      conflicted.current = hasConflict;
      latest.current = {
        jobId: id,
        resume: retained.resume,
        draft: retained.draft,
        dirty: true,
      };
      displayed.current = {
        job: view.job,
        templates: view.templates,
        drawing: nextDrawing,
        stopReason: nextStopReason,
      };
      setLoadError(null);
      setJob(view.job);
      setTemplates(view.templates);
      setResume(retained.resume);
      setDraft(retained.draft);
      setDirty(true);
      setDrawing(nextDrawing);
      commitStopReason(nextStopReason);
      if (hasConflict) {
        setSaveStatus("failed");
        setSaveError(CONFLICT_ERROR);
      } else {
        setSaveStatus("saved");
        setSaveError(null);
      }
      return;
    }

    if (latest.current.dirty) {
      const nextStopReason = await stopReasonPromise;
      if (
        !mounted.current ||
        sequence !== loadSequence.current ||
        latest.current.jobId !== id
      )
        return;
      applyDirtyView(nextStopReason);
      return;
    }

    const nextDraft = view.resume?.draft ?? null;
    const shown = latest.current.draft;
    const currentDrawing = displayed.current.drawing;

    // A store notification can echo our own save (including normalized
    // whitespace and dates), or a background freshness check on a cache hit
    // can confirm the draft is unchanged. Keep the exact text being edited,
    // its history, and its rendered preview.
    if (
      !isSwitchingJob &&
      shown &&
      nextDraft &&
      (JSON.stringify(shown) === JSON.stringify(nextDraft) ||
        ((history.current.past.length > 0 ||
          history.current.future.length > 0) &&
          view.resume?.updatedAt === latest.current.resume?.updatedAt &&
          JSON.stringify(latest.current.resume?.draft) ===
            JSON.stringify(nextDraft)))
    ) {
      const nextStopReason = await stopReasonPromise;
      if (
        !mounted.current ||
        sequence !== loadSequence.current ||
        latest.current.jobId !== id ||
        saving.current.has(id)
      )
        return;
      latest.current = { ...latest.current, resume: view.resume };
      displayed.current = {
        ...displayed.current,
        job: view.job,
        templates: view.templates,
        stopReason: nextStopReason,
      };
      setLoadError(null);
      setJob(view.job);
      setTemplates(view.templates);
      setResume(view.resume);
      commitStopReason(nextStopReason);
      if (
        !unsaved.current.has(id) &&
        !dirtyWhileHidden.current &&
        currentDrawing !== null &&
        currentDrawing.jobId === id &&
        currentDrawing.page !== null
      ) {
        writeResumeCache(id, {
          job: view.job,
          resume: view.resume,
          templates: view.templates,
          draft: nextDraft,
          page: currentDrawing.page,
          stopReason: nextStopReason,
        });
      }
      return;
    }

    const [nextDrawing, nextStopReason] = await Promise.all([
      nextDraft === null
        ? null
        : (reuseDrawing(currentDrawing, id, isSwitchingJob, nextDraft) ??
          renderPreview(id, nextDraft)),
      stopReasonPromise,
    ]);

    if (
      !mounted.current ||
      sequence !== loadSequence.current ||
      latest.current.jobId !== id ||
      saving.current.has(id)
    )
      return;

    if (latest.current.dirty || unsaved.current.has(id)) {
      if (displayed.current.job?.id === id) applyDirtyView(nextStopReason);
      return;
    }

    if (
      latest.current.resume &&
      view.resume &&
      view.resume.updatedAt < latest.current.resume.updatedAt
    )
      return;

    history.current = emptyHistory();
    conflicted.current = false;
    latest.current = {
      jobId: id,
      resume: view.resume,
      draft: nextDraft,
      dirty: false,
    };
    displayed.current = {
      job: view.job,
      templates: view.templates,
      drawing: nextDrawing,
      stopReason: nextStopReason,
    };
    setLoadError(null);
    setSaveError(null);
    setSaveStatus("saved");
    setDirty(false);
    setJob(view.job);
    setTemplates(view.templates);
    setResume(view.resume);
    setDraft(nextDraft);
    setDrawing(nextDrawing);
    commitStopReason(nextStopReason);

    if (
      !dirtyWhileHidden.current &&
      (nextDraft === null ||
        (nextDrawing !== null && nextDrawing.page !== null))
    ) {
      writeResumeCache(id, {
        job: view.job,
        resume: view.resume,
        templates: view.templates,
        draft: nextDraft,
        page: nextDrawing?.page ?? null,
        stopReason: nextStopReason,
      });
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
        if (finished) {
          setDirty(false);
          const currentJob = displayed.current.job;
          const currentDrawing = displayed.current.drawing;
          if (
            !unsaved.current.has(id) &&
            !dirtyWhileHidden.current &&
            currentJob !== null &&
            currentJob.id === id &&
            next.draft !== null &&
            currentDrawing !== null &&
            currentDrawing.jobId === id &&
            currentDrawing.draft === current &&
            currentDrawing.page !== null
          ) {
            writeResumeCache(id, {
              job: currentJob,
              resume: next,
              templates: displayed.current.templates,
              draft: next.draft,
              page: currentDrawing.page,
              stopReason: displayed.current.stopReason,
            });
          } else {
            invalidateResumeCache([id]);
          }
        } else {
          invalidateResumeCache([id]);
        }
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
    if (!dirty || saveStatus !== "saved" || job?.id !== jobId) return;
    const timer = setTimeout(() => void save(), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [dirty, draft, job?.id, jobId, save, saveStatus]);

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
    if (
      jobId === null ||
      !draft ||
      job?.id !== jobId ||
      latest.current.draft !== draft
    )
      return;
    const currentDrawing = displayed.current.drawing;
    if (currentDrawing?.jobId === jobId && currentDrawing.draft === draft)
      return;
    let active = true;
    const isCurrent = () =>
      active &&
      latest.current.jobId === jobId &&
      latest.current.draft === draft;
    const timer = setTimeout(
      () => {
        window.nestor.resumes.preview(jobId, draft).then(
          (next) => {
            if (!isCurrent()) return;
            const nextDrawing: DrawingState = {
              jobId,
              draft,
              page: next,
              error: null,
            };
            displayed.current = {
              ...displayed.current,
              drawing: nextDrawing,
            };
            setDrawing(nextDrawing);
            const currentJob = displayed.current.job;
            const currentResume = latest.current.resume;
            if (
              !latest.current.dirty &&
              !unsaved.current.has(jobId) &&
              !dirtyWhileHidden.current &&
              currentJob?.id === jobId &&
              currentResume !== null &&
              currentResume.draft !== null
            ) {
              writeResumeCache(jobId, {
                job: currentJob,
                resume: currentResume,
                templates: displayed.current.templates,
                draft: currentResume.draft,
                page: next,
                stopReason: displayed.current.stopReason,
              });
            }
          },
          (error: unknown) => {
            if (!isCurrent() || isSupersededPreviewError(error)) return;
            const nextDrawing: DrawingState = {
              jobId,
              draft,
              page: null,
              error: describeError(error),
            };
            displayed.current = {
              ...displayed.current,
              drawing: nextDrawing,
            };
            setDrawing(nextDrawing);
          },
        );
      },
      latest.current.dirty ? PREVIEW_DELAY_MS : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [jobId, job?.id, draft, previewRequest]);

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

  const displayedJobId = job?.id ?? null;

  return {
    job,
    resume,
    templates,
    draft,
    dirty,
    saveStatus,
    saveError,
    switching:
      jobId !== null && displayedJobId !== null && displayedJobId !== jobId,
    // Local edits leave the last successful paper mounted until the new
    // drawing arrives. Uncached job switches also keep the displayed job's
    // paper mounted until the new job and its preview commit together.
    preview:
      displayedJobId !== null && drawing?.jobId === displayedJobId && draft
        ? drawing.page
        : null,
    previewError:
      displayedJobId !== null &&
      drawing?.jobId === displayedJobId &&
      drawing.draft === draft
        ? drawing.error
        : null,
    redraw: () => {
      displayed.current = { ...displayed.current, drawing: null };
      setDrawing(null);
      retryPreview((n) => n + 1);
    },
    loadError,
    stopReason: displayedJobId !== null ? stopReason : null,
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
