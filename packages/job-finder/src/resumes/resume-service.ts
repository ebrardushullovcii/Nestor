import {
  createResumeListingReader,
  isRecoverablePostingReadError,
  PostingClosedError,
  PostingIneligibleError,
  PostingMismatchError,
  PostingUnreadableError,
  PostingVerificationTransientError,
} from "./read-resume-listing";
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
  normalizeEmployerKey,
  writesResumesOnShortlist,
  type CandidateProfile,
  type ResumeCommandOutputs,
  type ResumeDraft,
  type ResumeLevel,
} from "@nestor/contracts";
import { createAdaptiveConcurrencyLimiter } from "@nestor/core";
import {
  readFitCompanyApplicationHistory,
  readSavedCountryOptionFallbacks,
  readSavedFitAnswers,
} from "@nestor/db/applications";
import {
  createResumeStore,
  type JobStore,
  type ResumeStore,
  type ResumeWriteLease,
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
/** Background resume concurrency while a job search is actively running (deferred so shortlist reads/writes never contend with Quick Search). */
const MAX_WRITERS_DURING_SEARCH = 0;
const SEARCH_RECHECK_MS = 2_000;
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
  /** Optional readiness barrier before live browser posting verification runs. */
  waitForBrowserReady?: () => Promise<void>;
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
  const runningLeases = new Map<number, ResumeWriteLease>();
  const pendingImmediate = new Set<number>();
  const rejectedRequests = new Set<number>();
  const scheduled = new Map<number, ReturnType<typeof setTimeout>>();
  const withListing = createResumeListingReader({
    store,
    resumes,
    ...(deps.browserRuntime
      ? {
          readPosting: createBrowserPostingReader({
            browserRuntime: deps.browserRuntime,
            aiClient: deps.aiClient,
            readInputs: () => deps.readInputs(),
            readCompanyHistory: (company) =>
              readFitCompanyApplicationHistory(store, [company]).get(
                normalizeEmployerKey(company),
              ),
            readSavedAnswers: () => readSavedFitAnswers(store),
            readCountryOptionFallbacks: (currentCountry) =>
              readSavedCountryOptionFallbacks(store, currentCountry),
            readPriorApplication: (jobId) => {
              const prior = store
                .sql(
                  `SELECT state, posting_closed, disposition, error FROM applications
                   WHERE job_id = ? ORDER BY id DESC LIMIT 1`,
                )
                .get(jobId) as
                | {
                    state: string;
                    posting_closed: number;
                    disposition: string | null;
                    error: string | null;
                  }
                | undefined;
              return prior
                ? {
                    state: prior.state,
                    postingClosed: prior.posting_closed === 1,
                    disposition: prior.disposition,
                    error: prior.error,
                  }
                : undefined;
            },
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
  let writeOnShortlist: boolean | null = null;
  let writeOnShortlistRead = 0;
  let syncWriteOnShortlistInFlight = false;
  const autoInFlight = new Set<number>();

  const syncWriteOnShortlist = () => {
    const read = ++writeOnShortlistRead;
    syncWriteOnShortlistInFlight = true;
    void deps
      .readInputs()
      .then((inputs) => {
        if (stopped || read !== writeOnShortlistRead) return;
        syncWriteOnShortlistInFlight = false;
        writeOnShortlist = writesResumesOnShortlist(inputs.settings);
        if (writeOnShortlist) {
          pump();
        } else {
          for (const timer of scheduled.values()) clearTimeout(timer);
          scheduled.clear();
        }
      })
      .catch(() => {
        if (read === writeOnShortlistRead) {
          syncWriteOnShortlistInFlight = false;
        }
        // Defer until a subsequent shortlist/pump/settings event retries.
      });
  };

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
      writeOnShortlist = writesResumesOnShortlist(inputs.settings);
      if (
        stopped ||
        signal.aborted ||
        (!immediate && !writeOnShortlist) ||
        store.getJob(jobId)?.stage !== "shortlisted"
      )
        return;
      if (
        !immediate &&
        isSearchRunning() &&
        activeAutoWriters > MAX_WRITERS_DURING_SEARCH
      ) {
        deferredForSearch = true;
        return;
      }
      if (!hasResumeWriterEvidence(inputs.profile)) {
        if (readAtRevision === profileRevision) waitingForProfile = true;
        return;
      }
      const lease = resumes.startWritingLease(
        jobId,
        resolveProfileResumeLevel(inputs),
      );
      if (!lease) return;
      runningLeases.set(jobId, lease);
      let settled = false;
      try {
        let job = requireJob(jobId);
        if (lease.level !== "original") {
          if (deps.browserRuntime && deps.waitForBrowserReady) {
            try {
              await deps.waitForBrowserReady();
            } catch (error) {
              if (stopped || signal.aborted) return;
              throw new PostingVerificationTransientError(
                error instanceof Error ? error.message : String(error),
                { cause: error },
              );
            }
            if (
              stopped ||
              signal.aborted ||
              store.getJob(jobId)?.stage !== "shortlisted"
            )
              return;
          }
          if (
            !immediate &&
            isSearchRunning() &&
            activeAutoWriters > MAX_WRITERS_DURING_SEARCH
          ) {
            deferredForSearch = true;
            return;
          }
          job = await withListing(requireJob(jobId), signal);
        }
        if (
          stopped ||
          signal.aborted ||
          store.getJob(jobId)?.stage !== "shortlisted"
        )
          return;
        if (
          !immediate &&
          isSearchRunning() &&
          activeAutoWriters > MAX_WRITERS_DURING_SEARCH
        ) {
          deferredForSearch = true;
          return;
        }
        const draft = await writeResume(deps, {
          ...inputs,
          job,
          level: lease.level,
          signal,
          ...(immediate ? { bypassPrefixWarm: true } : {}),
        });
        if (
          stopped ||
          signal.aborted ||
          store.getJob(jobId)?.stage !== "shortlisted"
        )
          return;
        if (resumes.finishWriting(jobId, draft, lease)) {
          settled = true;
          writers.recordSuccess();
        }
      } catch (error) {
        // A write the app's shutdown stopped is picked up at the next start.
        if (stopped) return;
        if (signal.aborted) {
          resumes.requeue(jobId, lease);
          settled = true;
        } else if (getRejectedModelRequest(error)) {
          rejectedRequests.add(jobId);
          resumes.parkWriting(jobId, NESTOR_REQUEST_REJECTED_MESSAGE, lease);
          settled = true;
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
          resumes.requeue(jobId, lease);
          settled = true;
        } else if (error instanceof PostingClosedError) {
          resumes.failWriting(jobId, describeFailure(error), lease);
          store.transaction(() => {
            const retired = store
              .sql(
                `UPDATE jobs
                 SET closed_from_stage = 'shortlisted',
                     stage = 'hidden',
                     hide_owner = 'closed_listing',
                     stage_at = ?,
                     stage_note = 'Closed: this vacancy is no longer accepting applications.'
                 WHERE id = ? AND stage = 'shortlisted'`,
              )
              .run(Date.now(), jobId);
            if (Number(retired.changes) > 0) {
              store.notify({
                cause: "stage",
                stages: ["shortlisted", "hidden"],
                ids: [jobId],
                searchId: null,
              });
            }
          });
          settled = true;
        } else if (isRecoverablePostingReadError(error)) {
          resumes.failWriting(jobId, describeFailure(error), lease, {
            recoverableRead: true,
          });
          settled = true;
        } else {
          resumes.failWriting(jobId, describeFailure(error), lease);
          settled = true;
        }
      } finally {
        if (runningLeases.get(jobId) === lease) runningLeases.delete(jobId);
        if (stopped) {
          resumes.releaseWriteLease(jobId, lease);
        } else if (!settled) {
          resumes.requeue(jobId, lease);
        }
      }
    } finally {
      if (countedAsAuto) activeAutoWriters -= 1;
      autoInFlight.delete(jobId);
      release();
      if (running.get(jobId) === controller) running.delete(jobId);
      const rerunImmediate = !stopped && pendingImmediate.delete(jobId);
      if (rerunImmediate) {
        pump(jobId);
      } else if (deferredForSearch) {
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
    if (
      immediateId !== undefined &&
      !running.has(immediateId) &&
      !rejectedRequests.has(immediateId)
    ) {
      const targetJob = store.getJob(immediateId);
      const targetResume = resumes.get(immediateId);
      if (
        targetJob?.stage === "shortlisted" &&
        (!targetResume || targetResume.state === "queued")
      ) {
        clearTimeout(scheduled.get(immediateId));
        launch(immediateId, true);
      }
    }
    if (writeOnShortlist !== true) {
      if (writeOnShortlist === null && !syncWriteOnShortlistInFlight) {
        syncWriteOnShortlist();
      }
      return;
    }
    const searchActive = isSearchRunning();
    let deferredForSearch = false;
    for (const jobId of resumes.listUnwritten(50, rejectedRequests)) {
      if (running.has(jobId)) continue;
      if (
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
    if (
      stopped ||
      waitingForProfile ||
      running.size > 0 ||
      writeOnShortlist !== true
    ) {
      if (
        !stopped &&
        writeOnShortlist === null &&
        !syncWriteOnShortlistInFlight
      ) {
        syncWriteOnShortlist();
      }
      return false;
    }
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
    if (level === "original") {
      pendingImmediate.delete(jobId);
      running.get(jobId)?.abort();
    } else if (running.has(jobId)) {
      pendingImmediate.add(jobId);
      running.get(jobId)?.abort();
    }
    const resume = store.transaction(() => {
      const changed = resumes.setLevel(jobId, level);
      if (level !== "original") return changed;
      // Original reuses the imported file. Finish it in this transaction so
      // neither an old writer nor a queued command reply can hold approval up.
      const lease = resumes.startWritingLease(jobId, level);
      if (lease) resumes.finishWriting(jobId, null, lease);
      return resumes.get(jobId)!;
    });
    if (level !== "original") pump(jobId);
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
      writeOnShortlist = null;
      resumes.requeue();
      unsubscribe = store.onChange((change) => {
        if (change.cause === "settings") {
          writeOnShortlist = null;
          syncWriteOnShortlist();
          return;
        }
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
      syncWriteOnShortlist();
    },

    stop() {
      stopped = true;
      writeOnShortlist = null;
      writeOnShortlistRead++;
      syncWriteOnShortlistInFlight = false;
      pendingImmediate.clear();
      for (const [jobId, lease] of runningLeases) {
        resumes.releaseWriteLease(jobId, lease);
      }
      runningLeases.clear();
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
      pendingImmediate.delete(jobId);
      const restored = resumes.undoLevel(jobId, changeId);
      running.get(jobId)?.abort();
      return restored;
    },
    undoChange(jobId: number, changeId: string) {
      return resumes.undoChange(jobId, changeId);
    },

    /** Writes a failed or finished resume again at its own level. */
    rewrite(jobId: number) {
      const current = resumes.get(jobId);
      if (!current) {
        pump(jobId);
        return null;
      }
      if (current.state === "failed") {
        rejectedRequests.delete(jobId);
        if (resumes.requeueFailed(jobId)) {
          pump(jobId);
          return resumes.get(jobId);
        }
      }
      return setLevel(jobId, current.level);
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
  if (
    error instanceof PostingClosedError ||
    error instanceof PostingIneligibleError ||
    error instanceof PostingMismatchError ||
    error instanceof PostingUnreadableError
  )
    return error.message;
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
