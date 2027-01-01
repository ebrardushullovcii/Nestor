import type {
  JobChange,
  JobDetail,
  ResumeDraft,
  ResumePreviewResult,
  StoredResume,
} from "@nestor/contracts";
import { useEffectWhileKeptRouteShown } from "../../../shared/layout/kept-route-visibility";
import type { StopReason } from "../../job/application-stop-reason";
import type { ResumeTemplates } from "./resume-view-state";
import { loadStopReason } from "../../job/resume-stop-reason";
import { renderPreview } from "./resume-preview-drawing";

/** Bounded cache of recently viewed clean saved resumes for instant switches. */
const MAX_CACHE = 24;

interface CachedResumeView {
  job: JobDetail;
  resume: StoredResume | null;
  templates: ResumeTemplates;
  draft: ResumeDraft | null;
  page: ResumePreviewResult | null;
  stopReason: StopReason | null;
}

const resumeCache = new Map<number, CachedResumeView>();
let cacheGeneration = 0;
const prefetching = new Set<number>();

export function readResumeCache(jobId: number): CachedResumeView | undefined {
  const entry = resumeCache.get(jobId);
  if (!entry) return undefined;
  // Refresh LRU recency.
  resumeCache.delete(jobId);
  resumeCache.set(jobId, entry);
  return entry;
}

export function writeResumeCache(jobId: number, entry: CachedResumeView): void {
  resumeCache.delete(jobId);
  resumeCache.set(jobId, entry);
  while (resumeCache.size > MAX_CACHE) {
    const oldest = resumeCache.keys().next().value;
    if (oldest === undefined) break;
    resumeCache.delete(oldest);
  }
}

export function invalidateResumeCache(ids: readonly number[] | null): void {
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

export function affectsShortlistedResumes(change: JobChange): boolean {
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
