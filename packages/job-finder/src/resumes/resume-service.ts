import { createResumeListingReader } from "./read-resume-listing";
import { createResumeCommandReads } from "./resume-commands";
import { editResumeDraft, dropsResumeContent } from "./edit-resume";
import type { EditResumeInput } from "@nestor/contracts";
import {
  getAiProviderAccessFailure,
  getRejectedModelRequest,
  isAiProviderAccessMessage,
  isAiProviderRateLimited,
  isAiServiceBusy,
  withModelProviderProgress,
} from "@nestor/ai-providers";
import { APP_AI_ACCESS, type AiAccessWatch } from "../internal/ai-access-watch";
import {
  hasProfileSetupPlaceholderValue,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  type CandidateProfile,
  type ResumeCommandOutputs,
  type ResumeDraft,
  type ResumeLevel,
} from "@nestor/contracts";
import { createAdaptiveConcurrencyLimiter } from "@nestor/core";
import {
  createResumeStore,
  type JobStore,
  type ResumeStore,
} from "@nestor/db/job-store";

import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import { createBrowserPostingReader } from "../internal/browser-listing-read";
import { normalizeResumeDraftEntryOrdering } from "../internal/resume-entry-ordering";
import { buildResumeRenderDocument } from "../internal/resume-workspace-helpers";
import type { JobFinderDocumentManager } from "../internal/workspace-service-contracts";
import {
  resolveProfileResumeLevel,
  toResumeJob,
  writeResume,
  type ResumeWriterDeps,
  type ResumeWriterInputs,
} from "./write-resume";

/** Resumes written at once; it drops toward two when the AI says it is busy. */
const MAX_WRITERS = 6;
/** Background resume concurrency while a job search is actively running. */
const MAX_WRITERS_DURING_SEARCH = 1;
const SEARCH_RECHECK_MS = 5_000;
const AUTOMATIC_START_DELAY_MS = 1_500;
/** How long a write the AI turned away waits before the queue tries again. */
const BUSY_RETRY_MS = 30_000;

/** Identity alone cannot ground a replacement for an existing tailored draft. */
function hasResumeWriterEvidence(profile: CandidateProfile): boolean {
  return Boolean(
    profile.baseResume.textContent?.trim() ||
    profile.baseResume.storagePath ||
    (profile.headline?.trim() &&
      !hasProfileSetupPlaceholderValue("headline", profile.headline)) ||
    (profile.summary?.trim() &&
      !hasProfileSetupPlaceholderValue("summary", profile.summary)) ||
    profile.skills.length ||
    profile.experiences.some(
      (record) =>
        !record.isDraft &&
        (record.title?.trim() ||
          record.companyName?.trim() ||
          record.achievements.length),
    ) ||
    profile.education.some(
      (record) =>
        !record.isDraft && (record.schoolName?.trim() || record.degree?.trim()),
    ) ||
    profile.projects.length,
  );
}

export interface ResumeServiceDeps extends ResumeWriterDeps {
  store: JobStore;
  documentManager: ResumeWriterDeps["documentManager"] &
    Pick<JobFinderDocumentManager, "renderResumePreview">;
  /** The person's profile and settings, read fresh for each write. */
  readInputs(): Promise<ResumeWriterInputs>;
  /** Nestor's browser, where the model reads a posting the job lacks. */
  browserRuntime?: Pick<BrowserSessionRuntime, "runAgentDiscovery">;
  /** Whether the AI account lets calls through; the app's own by default. */
  aiAccess?: AiAccessWatch;
  /** Optional live check for whether a job search is actively running (not parked). */
  isSearchActive?: () => boolean;
}

export type ResumeView = ResumeCommandOutputs["get_resume"];

export type ResumeService = ReturnType<typeof createResumeService>;

/**
 * Writes a resume for every shortlisted job, several at once, and owns the
 * editor's actions on them. Approving one moves its job to the `resume`
 * stage, which is what Apply reads.
 */
export function createResumeService(deps: ResumeServiceDeps) {
  const { store } = deps;
  const resumes: ResumeStore = createResumeStore(store);
  const writers = createAdaptiveConcurrencyLimiter({
    max: MAX_WRITERS,
    min: 2,
  });
  const running = new Map<number, AbortController>();
  const rejectedRequests = new Set<number>();
  const scheduled = new Map<number, ReturnType<typeof setTimeout>>();
  const withListing = createResumeListingReader({
    resumes,
    ...(deps.browserRuntime
      ? {
          readPosting: createBrowserPostingReader({
            browserRuntime: deps.browserRuntime,
            aiClient: deps.aiClient,
            readInputs: () => deps.readInputs(),
          }),
        }
      : {}),
  });
  let stopped = true;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let searchRecheckTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubscribe: (() => void) | null = null;
  let stopWatchingAccess: (() => void) | null = null;
  let waitingForProfile = false;
  let profileRevision = 0;
  let activeAutoWriters = 0;
  const autoInFlight = new Set<number>();

  // A parked search keeps state='running' in the store with a non-null error
  // message while waiting for the person or account recovery; only an active
  // (non-parked) search should throttle background resume writers.
  const isSearchRunning = () => {
    if (deps.isSearchActive) return deps.isSearchActive();
    const latest = store.searches.latest();
    return latest?.state === "running" && !latest.error;
  };
  const scheduleSearchRecheck = () => {
    if (stopped || searchRecheckTimer || retryTimer) return;
    searchRecheckTimer = setTimeout(() => {
      searchRecheckTimer = null;
      if (!retryTimer) pump();
    }, SEARCH_RECHECK_MS);
    searchRecheckTimer.unref();
  };

  const requireJob = (jobId: number) => {
    const job = store.getJob(jobId);
    if (!job) throw new Error(`Job ${jobId} is no longer saved.`);
    return job;
  };

  async function write(
    jobId: number,
    controller: AbortController,
    immediate: boolean,
  ) {
    const release = await writers.acquire();
    const { signal } = controller;
    let countedAsAuto = false;
    let deferredForSearch = false;
    try {
      if (stopped || signal.aborted) return;
      // Re-check after acquiring a limiter slot: a job queued before a search
      // started must not bypass the active-search concurrency cap when it
      // acquires a slot while the search is now running.
      if (
        !immediate &&
        isSearchRunning() &&
        activeAutoWriters >= MAX_WRITERS_DURING_SEARCH
      ) {
        deferredForSearch = true;
        return;
      }
      if (!immediate) {
        activeAutoWriters += 1;
        countedAsAuto = true;
      }
      const readAtRevision = profileRevision;
      const inputs = await deps.readInputs();
      if (
        stopped ||
        signal.aborted ||
        store.getJob(jobId)?.stage !== "shortlisted"
      )
        return;
      if (!hasResumeWriterEvidence(inputs.profile)) {
        if (readAtRevision === profileRevision) waitingForProfile = true;
        return;
      }
      const level = resumes.startWriting(
        jobId,
        resolveProfileResumeLevel(inputs),
      );
      if (!level) return;
      try {
        const job =
          level === "original"
            ? requireJob(jobId)
            : await withListing(requireJob(jobId), signal);
        if (
          stopped ||
          signal.aborted ||
          store.getJob(jobId)?.stage !== "shortlisted"
        )
          return;
        const draft = await writeResume(deps, {
          ...inputs,
          job,
          level,
          signal,
          ...(immediate ? { bypassPrefixWarm: true } : {}),
        });
        if (
          stopped ||
          signal.aborted ||
          store.getJob(jobId)?.stage !== "shortlisted"
        )
          return;
        resumes.finishWriting(jobId, draft);
        writers.recordSuccess();
      } catch (error) {
        // A write the app's shutdown stopped is picked up at the next start.
        if (stopped) return;
        if (signal.aborted) {
          resumes.requeue(jobId);
        } else if (getRejectedModelRequest(error)) {
          rejectedRequests.add(jobId);
          resumes.parkWriting(jobId, NESTOR_REQUEST_REJECTED_MESSAGE);
        } else if (
          !getAiProviderAccessFailure(error) &&
          (isAiProviderRateLimited(error) || isAiServiceBusy(error))
        ) {
          writers.recordOverload();
          if (searchRecheckTimer) {
            clearTimeout(searchRecheckTimer);
            searchRecheckTimer = null;
          }
          retryTimer ??= setTimeout(() => {
            retryTimer = null;
            pump();
          }, BUSY_RETRY_MS);
          resumes.requeue(jobId);
        } else {
          resumes.failWriting(jobId, describeFailure(error));
        }
      }
    } finally {
      if (countedAsAuto) activeAutoWriters -= 1;
      autoInFlight.delete(jobId);
      if (!stopped && signal.aborted) resumes.requeue(jobId);
      release();
      running.delete(jobId);
      if (deferredForSearch) {
        if (!retryTimer) scheduleSearchRecheck();
      } else if (!retryTimer && !waitingForProfile) {
        pump();
      }
    }
  }

  function launch(jobId: number, immediate = false) {
    scheduled.delete(jobId);
    if (
      stopped ||
      running.has(jobId) ||
      rejectedRequests.has(jobId) ||
      store.getJob(jobId)?.stage !== "shortlisted"
    )
      return;
    // Keep background resume writing from starving an active search on the
    // shared provider route; explicit user-triggered writes still start now.
    if (
      !immediate &&
      isSearchRunning() &&
      autoInFlight.size >= MAX_WRITERS_DURING_SEARCH
    ) {
      scheduleSearchRecheck();
      return;
    }
    const controller = new AbortController();
    running.set(jobId, controller);
    if (!immediate) autoInFlight.add(jobId);
    void withModelProviderProgress(
      (waiting) => resumes.setProviderWaiting(jobId, waiting),
      () => write(jobId, controller, immediate),
    );
  }

  const access = deps.aiAccess ?? APP_AI_ACCESS;

  function pump(immediateId?: number) {
    if (stopped || waitingForProfile) return;
    // While the AI account refuses calls, queued writes wait in the queue
    // instead of each failing; the periodic check starts one. The person's
    // own rewrite still goes, and reaches the service now.
    if (access.status() === "blocked") {
      if (
        immediateId !== undefined &&
        !running.has(immediateId) &&
        !rejectedRequests.has(immediateId)
      ) {
        access.letCallsThrough();
        clearTimeout(scheduled.get(immediateId));
        launch(immediateId, true);
      }
      return;
    }
    if (retryTimer) {
      if (
        immediateId !== undefined &&
        !running.has(immediateId) &&
        !rejectedRequests.has(immediateId)
      ) {
        clearTimeout(scheduled.get(immediateId));
        launch(immediateId, true);
      }
      return;
    }
    const searchActive = isSearchRunning();
    let deferredForSearch = false;
    for (const jobId of resumes.listUnwritten(50, rejectedRequests)) {
      if (running.has(jobId)) continue;
      if (jobId === immediateId) {
        clearTimeout(scheduled.get(jobId));
        launch(jobId, true);
      } else if (
        searchActive &&
        autoInFlight.size + scheduled.size >= MAX_WRITERS_DURING_SEARCH
      ) {
        deferredForSearch = true;
      } else if (!scheduled.has(jobId)) {
        scheduled.set(
          jobId,
          setTimeout(() => launch(jobId, false), AUTOMATIC_START_DELAY_MS),
        );
      }
    }
    if (deferredForSearch) scheduleSearchRecheck();
  }

  /** A job moved off Shortlisted mid-write stops writing; it resumes if it comes back. */
  function stopWritesThatLeft() {
    for (const [jobId, timer] of scheduled) {
      if (store.getJob(jobId)?.stage === "shortlisted") continue;
      clearTimeout(timer);
      scheduled.delete(jobId);
    }
    if (running.size === 0) return;
    const shortlisted = new Set(
      store
        .sql(
          `SELECT id FROM jobs WHERE stage = 'shortlisted'
         AND id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify([...running.keys()]))
        .map((row) => (row as { id: number }).id),
    );
    for (const [jobId, controller] of running) {
      if (!shortlisted.has(jobId)) controller.abort();
    }
  }

  /**
   * Resumes the AI account refused go back in the queue, at its normal
   * pace: all of them once calls go through again, or the oldest one as the
   * check while the account still refuses. True when one went back.
   */
  function retryRefusedWrites(): boolean {
    if (stopped) return false;
    let requeued = false;
    for (const { jobId, error } of resumes.listFailed())
      if (isAiProviderAccessMessage(error) && resumes.requeueFailed(jobId))
        requeued = true;
    if (requeued) pump();
    return requeued;
  }

  /** The check while the account refuses: one waiting write, started now. */
  function checkWithOneWrite(): boolean {
    if (stopped || waitingForProfile || running.size > 0) return false;
    const refused = resumes
      .listFailed()
      .find(({ error }) => isAiProviderAccessMessage(error));
    if (refused && !resumes.requeueFailed(refused.jobId)) return false;
    const jobId =
      refused?.jobId ?? resumes.listUnwritten(1, rejectedRequests)[0];
    if (jobId === undefined) return false;
    clearTimeout(scheduled.get(jobId));
    launch(jobId);
    return running.has(jobId);
  }

  function setLevel(jobId: number, level: ResumeLevel) {
    rejectedRequests.delete(jobId);
    if (level === "original") running.get(jobId)?.abort();
    const resume = store.transaction(() => {
      const changed = resumes.setLevel(jobId, level);
      if (level !== "original") return changed;
      // Original reuses the imported file. Finish it in this transaction so
      // neither an old writer nor a queued command reply can hold approval up.
      resumes.startWriting(jobId, level);
      resumes.finishWriting(jobId, null);
      return resumes.get(jobId)!;
    });
    pump(jobId);
    return resume;
  }

  async function renderPdf(
    jobId: number,
    draft: ResumeDraft,
    targetPath: string | null,
  ) {
    const inputs = await deps.readInputs();
    const artifact = await deps.documentManager.renderResumeArtifact({
      job: toResumeJob(requireJob(jobId)),
      profile: inputs.profile,
      renderDocument: buildResumeRenderDocument(inputs.profile, draft),
      templateId: draft.templateId,
      settings: inputs.settings,
      targetPath,
    });
    if (!artifact.storagePath) throw new Error("The PDF could not be written.");
    return { path: artifact.storagePath, sha256: artifact.sha256 };
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      rejectedRequests.clear();
      waitingForProfile = false;
      resumes.requeue();
      unsubscribe = store.onChange((change) => {
        if (change.cause === "profile") {
          profileRevision++;
          waitingForProfile = false;
          pump();
          return;
        }
        if (change.cause === "found" || change.cause === "fit") return;
        if (!change.stages.includes("shortlisted")) return;
        stopWritesThatLeft();
        pump();
      });
      const stopHearing = access.onChange((status) => {
        if (status !== "available") return;
        if (!retryRefusedWrites()) pump();
      });
      const stopChecking = access.onRecheck(checkWithOneWrite);
      stopWatchingAccess = () => {
        stopHearing();
        stopChecking();
      };
      // A resume the account refused before this start is tried again now,
      // unless the account is known to refuse still; then it waits.
      if (access.status() !== "blocked") retryRefusedWrites();
      pump();
    },

    stop() {
      stopped = true;
      unsubscribe?.();
      unsubscribe = null;
      stopWatchingAccess?.();
      stopWatchingAccess = null;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      if (searchRecheckTimer) clearTimeout(searchRecheckTimer);
      searchRecheckTimer = null;
      for (const timer of scheduled.values()) clearTimeout(timer);
      scheduled.clear();
      for (const controller of running.values()) controller.abort();
    },

    ...createResumeCommandReads(store, () =>
      deps.documentManager.listResumeTemplates(),
    ),

    saveDraft(
      jobId: number,
      draft: ResumeDraft,
      expectedUpdatedAt: string,
      allowRemoval = false,
    ) {
      if (
        !allowRemoval &&
        dropsResumeContent(resumes.get(jobId)?.draft ?? null, draft)
      )
        throw new Error(
          "This save would remove existing resume content. Use edit_resume for a targeted edit. Only set allowRemoval for an explicitly requested removal or full replacement.",
        );
      // The editor's Reset order asks for date order; saving applies it.
      return resumes.saveDraft(
        jobId,
        normalizeResumeDraftEntryOrdering(draft),
        expectedUpdatedAt,
      );
    },
    edit(input: EditResumeInput) {
      const current = resumes.get(input.jobId);
      if (!current?.draft)
        throw new Error("This resume has no editable draft.");
      return resumes.saveDraft(
        input.jobId,
        normalizeResumeDraftEntryOrdering(
          editResumeDraft(current.draft, input),
        ),
        input.expectedUpdatedAt,
      );
    },

    setLevel,

    undoLevel(jobId: number, changeId?: string) {
      const restored = resumes.undoLevel(jobId, changeId);
      running.get(jobId)?.abort();
      return restored;
    },
    undoChange(jobId: number, changeId: string) {
      return resumes.undoChange(jobId, changeId);
    },

    /** Writes a failed or finished resume again at its own level. */
    rewrite(jobId: number) {
      const level = resumes.get(jobId)?.level;
      if (!level) {
        pump(jobId);
        return null;
      }
      return setLevel(jobId, level);
    },

    async approve(jobId: number) {
      const resume = resumes.get(jobId);
      if (!resume || resume.state !== "ready") {
        throw new Error("This resume is still being written.");
      }
      const pdf = resume.draft
        ? await renderPdf(jobId, resume.draft, null)
        : null;
      return resumes.approve(
        jobId,
        pdf?.path ?? null,
        pdf?.sha256 ?? null,
        resume.updatedAt,
      );
    },

    async exportPdf(jobId: number, targetPath: string) {
      const draft = resumes.get(jobId)?.draft;
      if (!draft) throw new Error("This job sends your imported resume file.");
      return (await renderPdf(jobId, draft, targetPath)).path;
    },

    async preview(jobId: number, draft: ResumeDraft, signal?: AbortSignal) {
      const inputs = await deps.readInputs();
      return deps.documentManager.renderResumePreview(
        {
          job: toResumeJob(requireJob(jobId)),
          profile: inputs.profile,
          renderDocument: buildResumeRenderDocument(inputs.profile, draft),
          templateId: draft.templateId,
          settings: inputs.settings,
        },
        signal,
      );
    },
  };
}

function describeFailure(error: unknown): string {
  const access = getAiProviderAccessFailure(error);
  if (access) return access.message;
  const message = (
    error instanceof Error ? error.message : String(error)
  ).trim();
  if (isAiProviderAccessMessage(message)) {
    const unwrapped = message.replace(
      /^The resume could not be written:\s*/u,
      "",
    );
    return isAiProviderAccessMessage(unwrapped) ? unwrapped : message;
  }
  return `The resume could not be written: ${message}`;
}
