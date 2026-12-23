import {
  createResumeListingReader,
  hasPostingText,
  isRecoverablePostingReadError,
  PostingAccessBlockedError,
  PostingAiAccessError,
  PostingClosedError,
  PostingIneligibleError,
  PostingMismatchError,
  PostingUnreadableError,
} from "./read-resume-listing";
import { createResumeCommandReads } from "./resume-commands";
import { editResumeDraft, dropsResumeContent } from "./edit-resume";
import type { EditResumeInput } from "@nestor/contracts";
import {
  AI_MODEL_NOT_CONFIGURED_MESSAGE,
  aiProviderAccessReasonFromMessage,
  getAiProviderAccessFailure,
  getRejectedModelRequest,
  isAiProviderAccessMessage,
  isAiProviderRateLimited,
  isAiServiceBusy,
  NO_AI_PROVIDER_REASON,
  parseUsageSiteId,
  withModelProviderProgress,
  withModelUsageContext,
} from "@nestor/ai-providers";
import { APP_AI_ACCESS, type AiAccessWatch } from "../internal/ai-access-watch";
import {
  AiBehaviorPreferenceSchema,
  hasProfileSetupPlaceholderValue,
  NESTOR_REQUEST_REJECTED_MESSAGE,
  normalizeEmployerKey,
  resolveSpeedLimits,
  writesResumesOnShortlist,
  type CandidateProfile,
  type ReadDiscoveryPostingPage,
  type ResumeCommandOutputs,
  type ResumeDraft,
  type ResumeFailureAccessReason,
  type ResumeLevel,
  type ResumeRenderDocument,
  type SpeedLevel,
} from "@nestor/contracts";
import { createAdaptiveConcurrencyLimiter } from "@nestor/core";
import {
  readFitCompanyApplicationHistory,
  readSameUrlSendLedgerMatches,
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
import { hasActiveApplyWork } from "../job-search/fit-queue";
import { hasExpiredPostingDeadline } from "../job-search/fit-input";
import {
  resolveProfileResumeLevel,
  toResumeJob,
  writeResume,
  type ResumeWriterDeps,
  type ResumeWriterInputs,
} from "./write-resume";
import {
  attachUserRewriteNoteToDraft,
  extractUserRewriteNoteFromDraft,
  stripPendingUserRewriteNote,
} from "./resume-change-diff";
import {
  resumeWriterWaitingForProfile,
  resumeWriterWaitingForProfileStores as waitingForProfile,
} from "./resume-writer-profile-wait";

type ResumePipelineLimits = {
  /** Stage 1 (browser listing verification) concurrent slots when idle. */
  verify: number;
  /** Stage 1 (browser listing verification) concurrent slots while Search runs. */
  verifyDuringSearch: number;
  /** Stage 1 (browser listing verification) concurrent slots while Apply runs. */
  verifyDuringApply: number;
  /** Stage 2 (pure-AI resume writing, zero browser tabs) concurrent slots when idle. */
  write: number;
  /** Stage 2 (pure-AI resume writing) concurrent slots while Search runs. */
  writeDuringSearch: number;
  /** Stage 2 (pure-AI resume writing) concurrent slots while Apply runs. */
  writeDuringApply: number;
};

/**
 * Decoupled two-stage pipeline capacities scaled by the user's Speed setting:
 * Stage 1 (browser verification) is bounded by browser capacity and shares tabs
 * safely with Search/Apply; Stage 2 (pure-AI resume writing) uses zero browser
 * tabs and overlaps with both Stage 1 and active Search/Apply waves. Both stages
 * still sit behind adaptive limiters that back off on provider 429/busy.
 */
const RESUME_PIPELINE_LIMITS: Record<SpeedLevel, ResumePipelineLimits> = {
  standard: {
    verify: 4,
    verifyDuringSearch: 1,
    verifyDuringApply: 1,
    write: 6,
    writeDuringSearch: 2,
    writeDuringApply: 2,
  },
  faster: {
    verify: 6,
    verifyDuringSearch: 2,
    verifyDuringApply: 2,
    write: 10,
    writeDuringSearch: 4,
    writeDuringApply: 4,
  },
  maximum: {
    verify: 8,
    verifyDuringSearch: 3,
    verifyDuringApply: 2,
    write: 16,
    writeDuringSearch: 6,
    writeDuringApply: 6,
  },
};

/** Verified jobs buffered ahead of Stage 2 writers so writers stay fed without verifying far ahead. */
const WRITER_BUFFER_SIZE = 4;
const SEARCH_RECHECK_MS = 2_000;
const AUTOMATIC_START_DELAY_MS = 1_500;
const AUTOMATIC_START_STAGGER_MS = 50;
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
  /** Optional HTTP reader for direct structured ATS JSON verification (defaults to createHttpPageReader). */
  readHttpPage?: ReadDiscoveryPostingPage;
  /** Optional readiness barrier before live browser posting verification runs. */
  waitForBrowserReady?: () => Promise<void>;
  /** Whether the AI account lets calls through; the app's own by default. */
  aiAccess?: AiAccessWatch;
  /** Optional live check for whether a job search is actively running (not parked). */
  isSearchActive?: () => boolean;
  /** Optional live check for whether an Apply wave is actively running. */
  isApplyActive?: () => boolean;
  /** Optional Apply activity push hook so waiting stages wake immediately when Apply drains. */
  onApplyActivityChange?: (listener: (active: boolean) => void) => () => void;
  /** Optional Word (.docx) writer for exporting a prepared resume document. */
  writeResumeDocx?: (
    renderDocument: ResumeRenderDocument,
    targetPath: string,
  ) => Promise<string>;
}

export type ResumeView = ResumeCommandOutputs["get_resume"];

export type ResumeService = ReturnType<typeof createResumeService>;

export { resumeWriterWaitingForProfile };

/**
 * Writes a resume for every shortlisted job, several at once, and owns the
 * editor's actions on them. Approving one moves its job to the `resume`
 * stage, which is what Apply reads.
 */
export function createResumeService(deps: ResumeServiceDeps) {
  const { store } = deps;
  const resumes: ResumeStore = createResumeStore(store);
  let currentSpeedLevel: SpeedLevel = "standard";
  const verifiers = createAdaptiveConcurrencyLimiter({
    // Manual writes can arrive before the first settings read has resolved.
    max: 1,
    min: 2,
  });
  const writers = createAdaptiveConcurrencyLimiter({
    max: RESUME_PIPELINE_LIMITS[currentSpeedLevel].write,
    min: 2,
  });
  const running = new Map<number, AbortController>();
  const runningLeases = new Map<number, ResumeWriteLease>();
  const pendingImmediate = new Set<number>();
  // A manual write must survive transient interruptions even when the user
  // has opted out of automatic writing for the rest of the shortlist.
  const deferredManual = new Map<number, number>();
  const pendingRewriteNotes = new Map<number, string>();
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
            ...(deps.readHttpPage ? { readHttpPage: deps.readHttpPage } : {}),
            ...(deps.waitForBrowserReady
              ? { waitForBrowserReady: deps.waitForBrowserReady }
              : {}),
            readCompanyHistory: (company) =>
              readFitCompanyApplicationHistory(store, [company]).get(
                normalizeEmployerKey(company),
              ),
            readSameUrlSendLedgerMatches: (urls) =>
              readSameUrlSendLedgerMatches(store, { urls }),
            readSavedAnswers: () => readSavedFitAnswers(store),
            readCountryOptionFallbacks: (currentCountry) =>
              readSavedCountryOptionFallbacks(store, currentCountry),
            resolveEligibilityConflictPolicy: (job, settings) => {
              const isDailyRun = Boolean(
                store
                  .sql(
                    "SELECT 1 FROM daily_run_shortlist WHERE job_id = ? AND cycle_id IS NOT NULL",
                  )
                  .get(job.id),
              );
              if (isDailyRun) return "skip";
              const confirmed = Boolean(
                store
                  .sql(
                    "SELECT 1 FROM applications WHERE job_id = ? AND eligibility_conflict_confirmed = 1",
                  )
                  .get(job.id),
              );
              if (confirmed) return "always_apply";
              // A shortlisted job is the person's own selection. Under
              // "ask_once" Apply asks about a conflict on the form, so the
              // writer must not settle it as a skip first.
              return AiBehaviorPreferenceSchema.parse(settings.aiBehavior ?? {})
                .applying.eligibilityConflictBehavior;
            },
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
  let unsubscribeApplyActivity: (() => void) | null = null;
  let stopWatchingAccess: (() => void) | null = null;
  let profileRevision = 0;
  let accessRecovery = 0;
  let activeAutoVerifiers = 0;
  let activeAutoWriters = 0;
  let pendingVerifyAcquires = 0;
  let pendingWriteAcquires = 0;
  let verifiedAwaitingWriter = 0;
  let writeOnShortlist: boolean | null = null;
  let lastResolvedWriteOnShortlist: boolean | null = null;
  let profileHasEvidence: boolean | null = null;
  let writeOnShortlistRead = 0;
  let syncWriteOnShortlistInFlight = false;
  let unknownAccessProbeDone = false;

  const access = deps.aiAccess ?? APP_AI_ACCESS;

  const isAiAccessFailureRow = (row: {
    failure?: { kind?: string } | null | undefined;
    error?: string | null | undefined;
  }): boolean =>
    row.failure?.kind === "ai_access" || isAiProviderAccessMessage(row.error);

  type StageActivityLookup = {
    searchRunning: () => boolean;
    applyRunning: () => boolean;
  };
  type StageWaiter = {
    jobId: number;
    tryTake: (activity: StageActivityLookup) => boolean;
    promoteImmediate: () => void;
    defer: () => void;
  };
  const verifyWaiters: StageWaiter[] = [];
  const writeWaiters: StageWaiter[] = [];
  class GateDeferredError extends Error {
    override name = "GateDeferredError";
  }
  const deferAllGateWaiters = () => {
    for (const entry of verifyWaiters.splice(0)) entry.defer();
    for (const entry of writeWaiters.splice(0)) entry.defer();
  };
  const promoteParkedWaiter = (jobId: number): boolean => {
    for (const queue of [writeWaiters, verifyWaiters]) {
      const idx = queue.findIndex((entry) => entry.jobId === jobId);
      if (idx >= 0) {
        const [entry] = queue.splice(idx, 1);
        entry!.promoteImmediate();
        return true;
      }
    }
    return false;
  };

  // A parked search keeps state='running' in the store with a non-null error
  // message while waiting for the person or account recovery; only an active
  // (non-parked) search should throttle background resume stages.
  const isSearchRunning = () => {
    if (deps.isSearchActive) return deps.isSearchActive();
    const latest = store.searches.latest();
    return latest?.state === "running" && !latest.error;
  };
  const isApplyRunning = () =>
    deps.isApplyActive ? deps.isApplyActive() : hasActiveApplyWork(store);

  const createStageActivityLookup = (): StageActivityLookup => {
    let search: boolean | null = null;
    let apply: boolean | null = null;
    return {
      searchRunning: () => (search ??= isSearchRunning()),
      applyRunning: () => (apply ??= isApplyRunning()),
    };
  };

  const effectiveVerifyAutoLimit = (
    activity?: StageActivityLookup,
  ): number => {
    const limits = RESUME_PIPELINE_LIMITS[currentSpeedLevel];
    let cap = verifiers.capacity();
    const searchRunning = activity
      ? activity.searchRunning()
      : isSearchRunning();
    const applyRunning = activity ? activity.applyRunning() : isApplyRunning();
    if (searchRunning) cap = Math.min(cap, limits.verifyDuringSearch);
    if (applyRunning) cap = Math.min(cap, limits.verifyDuringApply);
    return cap;
  };

  const effectiveWriteAutoLimit = (
    activity?: StageActivityLookup,
  ): number => {
    const limits = RESUME_PIPELINE_LIMITS[currentSpeedLevel];
    let cap = writers.capacity();
    const searchRunning = activity
      ? activity.searchRunning()
      : isSearchRunning();
    const applyRunning = activity ? activity.applyRunning() : isApplyRunning();
    if (searchRunning) cap = Math.min(cap, limits.writeDuringSearch);
    if (applyRunning) cap = Math.min(cap, limits.writeDuringApply);
    return cap;
  };

  const freeAutoWriteSlots = (activity?: StageActivityLookup): number =>
    Math.max(
      0,
      Math.min(
        effectiveWriteAutoLimit(activity) - activeAutoWriters,
        writers.capacity() - writers.active() - pendingWriteAcquires,
      ),
    );

  const canStartAutoVerify = (activity?: StageActivityLookup): boolean => {
    if (
      stopped ||
      retryTimer ||
      access.status() === "blocked" ||
      writeOnShortlist !== true ||
      verifiers.active() + pendingVerifyAcquires >= verifiers.capacity()
    ) {
      return false;
    }
    const lookup = activity ?? createStageActivityLookup();
    return (
      activeAutoVerifiers < effectiveVerifyAutoLimit(lookup) &&
      verifiedAwaitingWriter + activeAutoVerifiers <
        freeAutoWriteSlots(lookup) + WRITER_BUFFER_SIZE
    );
  };

  const canStartAutoWrite = (activity?: StageActivityLookup): boolean => {
    if (
      stopped ||
      retryTimer ||
      access.status() === "blocked" ||
      writeOnShortlist !== true ||
      writers.active() + pendingWriteAcquires >= writers.capacity()
    ) {
      return false;
    }
    return activeAutoWriters < effectiveWriteAutoLimit(activity);
  };

  const scheduleQueueRecheck = () => {
    if (stopped || searchRecheckTimer || retryTimer) return;
    searchRecheckTimer = setTimeout(() => {
      searchRecheckTimer = null;
      if (!retryTimer) {
        wakeStageGates();
        pump();
      }
    }, SEARCH_RECHECK_MS);
    searchRecheckTimer.unref();
  };

  const drainWaiters = (
    queue: StageWaiter[],
    activity: StageActivityLookup,
  ) => {
    let taken = 0;
    while (taken < queue.length && queue[taken]!.tryTake(activity)) {
      taken += 1;
    }
    if (taken > 0) queue.splice(0, taken);
  };

  const wakeStageGates = () => {
    if (stopped || (writeWaiters.length === 0 && verifyWaiters.length === 0))
      return;
    const activity = createStageActivityLookup();
    drainWaiters(writeWaiters, activity);
    drainWaiters(verifyWaiters, activity);
    if (
      !retryTimer &&
      (verifyWaiters.length > 0 || writeWaiters.length > 0) &&
      activity.searchRunning()
    ) {
      scheduleQueueRecheck();
    }
  };

  const syncSpeedLevel = (settings: ResumeWriterInputs["settings"]) => {
    const { level, searchPages } = resolveSpeedLimits(settings);
    const limits = RESUME_PIPELINE_LIMITS[level];
    // Posting reads use browser pages. Apply the exact page setting even
    // when the preset is unchanged, without throttling the AI writers.
    const verify = Math.min(searchPages, limits.verify);
    if (level === currentSpeedLevel && verify === verifiers.max()) return;
    currentSpeedLevel = level;
    verifiers.setMax(verify);
    writers.setMax(limits.write);
    wakeStageGates();
  };

  async function acquireStagePermit(
    jobId: number,
    stage: "verify" | "write",
    signal: AbortSignal,
    immediate: boolean,
    onPromoted?: () => void,
  ): Promise<() => void> {
    const isVerify = stage === "verify";
    const limiter = isVerify ? verifiers : writers;
    const waiters = isVerify ? verifyWaiters : writeWaiters;
    const canStartAuto = isVerify ? canStartAutoVerify : canStartAutoWrite;
    const takeAuto = () => {
      if (isVerify) activeAutoVerifiers += 1;
      else activeAutoWriters += 1;
    };
    const releaseAuto = () => {
      if (isVerify) activeAutoVerifiers -= 1;
      else activeAutoWriters -= 1;
    };
    const takePending = () => {
      if (isVerify) pendingVerifyAcquires += 1;
      else pendingWriteAcquires += 1;
    };
    const releasePending = () => {
      if (isVerify) pendingVerifyAcquires -= 1;
      else pendingWriteAcquires -= 1;
    };
    let isImmediateLocal = immediate;

    while (true) {
      signal.throwIfAborted();
      let countedAsAuto = false;
      let countedAsPending = false;
      if (!isImmediateLocal) {
        if (
          stopped ||
          access.status() === "blocked" ||
          writeOnShortlist === false
        ) {
          throw new GateDeferredError(
            "Deferred while automatic writing is paused.",
          );
        }
        const initialActivity = createStageActivityLookup();
        if (canStartAuto(initialActivity)) {
          takeAuto();
          countedAsAuto = true;
        } else {
          if (!retryTimer && initialActivity.searchRunning())
            scheduleQueueRecheck();
          await new Promise<void>((resolve, reject) => {
            const entry: StageWaiter = {
              jobId,
              tryTake: (activity) => {
                if (!canStartAuto(activity)) return false;
                takeAuto();
                countedAsAuto = true;
                takePending();
                countedAsPending = true;
                signal.removeEventListener("abort", onAbort);
                resolve();
                return true;
              },
              promoteImmediate: () => {
                isImmediateLocal = true;
                onPromoted?.();
                signal.removeEventListener("abort", onAbort);
                resolve();
              },
              defer: () => {
                signal.removeEventListener("abort", onAbort);
                reject(
                  new GateDeferredError(
                    "Deferred while automatic writing is paused.",
                  ),
                );
              },
            };
            const onAbort = () => {
              const idx = waiters.indexOf(entry);
              if (idx >= 0) waiters.splice(idx, 1);
              reject(
                signal.reason instanceof Error
                  ? signal.reason
                  : new DOMException("Aborted", "AbortError"),
              );
            };
            waiters.push(entry);
            signal.addEventListener("abort", onAbort, { once: true });
          });
        }
      }

      let releaseLimiter: (() => void) | null = null;
      try {
        if (countedAsPending) {
          releasePending();
          countedAsPending = false;
        }
        releaseLimiter = await limiter.acquire(signal);
      } catch (error) {
        if (countedAsPending) {
          releasePending();
          countedAsPending = false;
        }
        if (countedAsAuto) {
          releaseAuto();
          wakeStageGates();
        }
        throw error;
      }

      // Re-check automatic admission invariants after obtaining a limiter
      // permit in case retry backoff, access blocking, writeOnShortlist=false,
      // or an active Search/Apply cap took effect while waiting.
      if (countedAsAuto) {
        if (
          stopped ||
          access.status() === "blocked" ||
          writeOnShortlist === false
        ) {
          releaseAuto();
          releaseLimiter();
          wakeStageGates();
          throw new GateDeferredError(
            "Deferred while automatic writing is paused.",
          );
        }
        const recheckActivity = createStageActivityLookup();
        const exceedsCap = isVerify
          ? activeAutoVerifiers > effectiveVerifyAutoLimit(recheckActivity) ||
            verifiedAwaitingWriter + activeAutoVerifiers >
              freeAutoWriteSlots(recheckActivity) + WRITER_BUFFER_SIZE
          : activeAutoWriters > effectiveWriteAutoLimit(recheckActivity);
        if (writeOnShortlist !== true || retryTimer !== null || exceedsCap) {
          releaseAuto();
          releaseLimiter();
          wakeStageGates();
          continue;
        }
      }

      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (countedAsAuto) releaseAuto();
        releaseLimiter?.();
        wakeStageGates();
      };
    }
  }

  const syncWriteOnShortlist = () => {
    const read = ++writeOnShortlistRead;
    syncWriteOnShortlistInFlight = true;
    void deps
      .readInputs()
      .then((inputs) => {
        if (stopped || read !== writeOnShortlistRead) return;
        syncWriteOnShortlistInFlight = false;
        syncSpeedLevel(inputs.settings);
        profileHasEvidence = hasResumeWriterEvidence(inputs.profile);
        const nextWriteOnShortlist = writesResumesOnShortlist(inputs.settings);
        const enabledFromDisabled =
          lastResolvedWriteOnShortlist === false && nextWriteOnShortlist;
        lastResolvedWriteOnShortlist = nextWriteOnShortlist;
        writeOnShortlist = nextWriteOnShortlist;
        if (writeOnShortlist) {
          if (enabledFromDisabled) unknownAccessProbeDone = false;
          wakeStageGates();
          if (profileHasEvidence) {
            if (!retryRefusedWrites()) {
              pump();
              probeOneRefusedWrite();
            }
          } else {
            pump();
          }
        } else {
          for (const timer of scheduled.values()) clearTimeout(timer);
          scheduled.clear();
          deferAllGateWaiters();
          retryRefusedWrites();
        }
      })
      .catch(() => {
        if (read === writeOnShortlistRead) {
          syncWriteOnShortlistInFlight = false;
          // At startup there may be no further store events to wake the queue.
          scheduleQueueRecheck();
        }
      });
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
    let isImmediate = immediate;
    const markImmediate = () => {
      isImmediate = true;
    };
    const { signal } = controller;
    const usesBrowserVerification = Boolean(deps.browserRuntime);
    const startAtWriteStage =
      !usesBrowserVerification || resumes.isListingVerified(jobId);
    let releaseVerify: (() => void) | null = null;
    let releaseWrite: (() => void) | null = null;
    let inWriterBuffer = false;
    let activeStage: "verify" | "write" = startAtWriteStage
      ? "write"
      : "verify";
    try {
      if (stopped || signal.aborted) return;
      if (!startAtWriteStage) {
        releaseVerify = await acquireStagePermit(
          jobId,
          "verify",
          signal,
          isImmediate,
          markImmediate,
        );
      } else {
        releaseWrite = await acquireStagePermit(
          jobId,
          "write",
          signal,
          isImmediate,
          markImmediate,
        );
      }
      if (stopped || signal.aborted) return;

      const readAtRevision = profileRevision;
      let inputs: ResumeWriterInputs;
      try {
        inputs = await deps.readInputs();
      } catch {
        // No lease exists yet. Automatic jobs re-enter via the ordinary
        // shortlist delay. A manual request needs its own wake-up.
        if (!stopped && !signal.aborted && isImmediate) {
          deferredManual.set(jobId, Date.now() + SEARCH_RECHECK_MS);
          scheduleQueueRecheck();
        }
        return;
      }
      if (stopped || signal.aborted) return;
      syncSpeedLevel(inputs.settings);
      profileHasEvidence = hasResumeWriterEvidence(inputs.profile);
      const prevWriteOnShortlist = writeOnShortlist;
      writeOnShortlist = writesResumesOnShortlist(inputs.settings);
      lastResolvedWriteOnShortlist = writeOnShortlist;
      if (prevWriteOnShortlist !== false && writeOnShortlist === false) {
        for (const timer of scheduled.values()) clearTimeout(timer);
        scheduled.clear();
        deferAllGateWaiters();
      }
      if (
        stopped ||
        signal.aborted ||
        (!isImmediate && !writeOnShortlist) ||
        store.getJob(jobId)?.stage !== "shortlisted"
      )
        return;

      // Re-check after readInputs: if Search or Apply started mid-read and
      // lowered the active-stage limit, release and re-enter the stage gate
      // before starting paid work so active limits stay strictly respected.
      if (!isImmediate) {
        if (
          releaseVerify !== null &&
          activeAutoVerifiers > effectiveVerifyAutoLimit()
        ) {
          releaseVerify();
          releaseVerify = null;
          releaseVerify = await acquireStagePermit(
            jobId,
            "verify",
            signal,
            isImmediate,
            markImmediate,
          );
        } else if (
          releaseWrite !== null &&
          activeAutoWriters > effectiveWriteAutoLimit()
        ) {
          releaseWrite();
          releaseWrite = null;
          releaseWrite = await acquireStagePermit(
            jobId,
            "write",
            signal,
            isImmediate,
            markImmediate,
          );
        }
        if (
          stopped ||
          signal.aborted ||
          (!isImmediate && !writeOnShortlist) ||
          store.getJob(jobId)?.stage !== "shortlisted"
        )
          return;
      }

      if (!hasResumeWriterEvidence(inputs.profile)) {
        if (isImmediate) deferredManual.set(jobId, 0);
        if (
          readAtRevision === profileRevision &&
          !waitingForProfile.has(store)
        ) {
          waitingForProfile.add(store);
          store.notify({
            cause: "resume",
            stages: ["shortlisted"],
            ids: null,
            searchId: null,
          });
        }
        return;
      }
      const current = resumes.get(jobId);
      const currentDraft = current?.draft;
      const rewriteNote =
        pendingRewriteNotes.get(jobId) ?? pendingNoteForLevel(current);
      const lease = resumes.startWritingLease(
        jobId,
        resolveProfileResumeLevel(inputs),
      );
      if (!lease) return;
      runningLeases.set(jobId, lease);
      const recoveryAtStart = accessRecovery;
      let listingVerified = Boolean(lease.listingVerified);
      let settled = false;
      try {
        let job = requireJob(jobId);
        const hasStaleAvailabilitySignal =
          Boolean(job.facts.atsAvailabilityEvidence) ||
          Boolean(job.facts.applyLinkRedirectEvidence?.genericOrNonPosting) ||
          Boolean(job.facts.activeFeedEvidence?.absentFromLatestCompleteRead) ||
          hasExpiredPostingDeadline(job);
        const canReuseVerifiedListing =
          listingVerified &&
          hasPostingText(job, job.description) &&
          !job.stageNote?.startsWith("Closed:") &&
          !hasStaleAvailabilitySignal;
        if (lease.level !== "original" && !canReuseVerifiedListing) {
          activeStage = "verify";
          if (usesBrowserVerification && !releaseVerify) {
            if (releaseWrite) {
              releaseWrite();
              releaseWrite = null;
            }
            releaseVerify = await acquireStagePermit(
              jobId,
              "verify",
              signal,
              isImmediate,
              markImmediate,
            );
          }
          const currentJob = requireJob(jobId);
          job = await withModelUsageContext(
            {
              jobId,
              siteId: parseUsageSiteId(currentJob.sightings[0]?.sourceId),
              applicationId: null,
            },
            () =>
              withListing(currentJob, signal, {
                assertCurrent() {
                  const row = resumes.get(jobId);
                  if (
                    runningLeases.get(jobId) !== lease ||
                    row?.state !== "writing" ||
                    row.level !== lease.level ||
                    row.updatedAt !== lease.updatedAt ||
                    store.getJob(jobId)?.stage !== "shortlisted"
                  )
                    throw new GateDeferredError();
                },
              }),
          );
          resumes.markListingVerified(jobId, lease);
          listingVerified = true;
          if (usesBrowserVerification) verifiers.recordSuccess();
        }
        const readyForStage2 =
          !stopped &&
          !signal.aborted &&
          store.getJob(jobId)?.stage === "shortlisted" &&
          lease.level !== "original" &&
          !releaseWrite;
        // Count the verified job in the handoff buffer BEFORE releasing Stage 1
        // so wakeStageGates() cannot admit extra verifiers past WRITER_BUFFER_SIZE.
        if (readyForStage2 && !isImmediate) {
          verifiedAwaitingWriter += 1;
          inWriterBuffer = true;
        }
        // Release Stage 1 browser-verification slot immediately so the next
        // shortlisted job can verify in the browser while this job writes.
        if (releaseVerify) {
          releaseVerify();
          releaseVerify = null;
        }
        if (
          stopped ||
          signal.aborted ||
          store.getJob(jobId)?.stage !== "shortlisted"
        )
          return;

        activeStage = "write";
        if (lease.level !== "original" && !releaseWrite) {
          try {
            releaseWrite = await acquireStagePermit(
              jobId,
              "write",
              signal,
              isImmediate,
              markImmediate,
            );
          } finally {
            if (inWriterBuffer) {
              verifiedAwaitingWriter -= 1;
              inWriterBuffer = false;
              wakeStageGates();
            }
          }
          if (
            stopped ||
            signal.aborted ||
            (!isImmediate && writeOnShortlist !== true) ||
            store.getJob(jobId)?.stage !== "shortlisted"
          )
            return;
        }

        const draft = await writeResume(deps, {
          ...inputs,
          job,
          level: lease.level,
          signal,
          ...(isImmediate ? { bypassPrefixWarm: true } : {}),
          ...(rewriteNote ? { rewriteNote, currentDraft } : {}),
        });
        if (
          stopped ||
          signal.aborted ||
          store.getJob(jobId)?.stage !== "shortlisted"
        )
          return;
        if (resumes.finishWriting(jobId, draft, lease)) {
          settled = true;
          pendingRewriteNotes.delete(jobId);
          writers.recordSuccess();
        }
      } catch (error) {
        // A write the app's shutdown stopped is picked up at the next start.
        if (stopped) return;
        const aiAccess = resolveResumeAiAccessError(error);
        if (aiAccess && access.status() === "unknown") {
          unknownAccessProbeDone = true;
        }
        if (isImmediate && !signal.aborted && aiAccess) {
          deferredManual.set(jobId, 0);
        }
        // Recovery can reach the account listeners before a refused
        // request unwinds. The failed-row sweep then missed this lease.
        if (
          signal.aborted ||
          error instanceof GateDeferredError ||
          (recoveryAtStart !== accessRecovery &&
            access.status() === "available" &&
            (isImmediate || writeOnShortlist === true) &&
            Boolean(aiAccess))
        ) {
          resumes.requeue(jobId, lease);
          settled = true;
        } else if (getRejectedModelRequest(error)) {
          rejectedRequests.add(jobId);
          resumes.parkWriting(jobId, NESTOR_REQUEST_REJECTED_MESSAGE, lease);
          settled = true;
        } else if (
          !aiAccess &&
          (isAiProviderRateLimited(error) || isAiServiceBusy(error))
        ) {
          if (isImmediate) deferredManual.set(jobId, 0);
          if (activeStage === "verify") verifiers.recordOverload();
          else writers.recordOverload();
          if (searchRecheckTimer) {
            clearTimeout(searchRecheckTimer);
            searchRecheckTimer = null;
          }
          retryTimer ??= setTimeout(() => {
            retryTimer = null;
            wakeStageGates();
            pump();
          }, BUSY_RETRY_MS);
          resumes.requeue(jobId, lease);
          settled = true;
        } else if (error instanceof PostingClosedError) {
          resumes.failWriting(jobId, error.message, lease, {
            postingResult: error.postingResult,
          });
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
        } else if (
          error instanceof PostingIneligibleError ||
          error instanceof PostingMismatchError
        ) {
          resumes.failWriting(jobId, error.message, lease, {
            postingResult: error.postingResult,
          });
          settled = true;
        } else if (aiAccess) {
          resumes.failWriting(jobId, aiAccess.message, lease, {
            failure: {
              stage: activeStage,
              kind: "ai_access",
              ...(aiAccess.reason ? { accessReason: aiAccess.reason } : {}),
              ...(listingVerified ? { verifiedListing: true } : {}),
            },
          });
          settled = true;
        } else if (error instanceof PostingAccessBlockedError) {
          resumes.failWriting(jobId, error.message, lease, {
            recoverableRead: true,
            failure: {
              stage: "verify",
              kind: error.accessBlockerReason,
            },
          });
          settled = true;
        } else if (error instanceof PostingUnreadableError) {
          resumes.failWriting(jobId, error.message, lease, {
            recoverableRead: true,
            failure: {
              stage: "verify",
              kind: "unreadable",
            },
          });
          settled = true;
        } else if (isRecoverablePostingReadError(error)) {
          resumes.failWriting(jobId, error.message, lease, {
            recoverableRead: true,
            failure: {
              stage: "verify",
              kind: "discovery",
            },
          });
          settled = true;
        } else {
          resumes.failWriting(jobId, describeWriterFailure(error), lease, {
            failure: {
              stage: activeStage,
              kind: activeStage === "write" ? "generation" : "discovery",
              ...(listingVerified ? { verifiedListing: true } : {}),
            },
          });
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
    } catch (error) {
      // Aborted or deferred while waiting at a stage gate before starting a lease.
      if (
        !stopped &&
        !signal.aborted &&
        !(error instanceof GateDeferredError)
      ) {
        throw error;
      }
    } finally {
      if (inWriterBuffer) {
        verifiedAwaitingWriter -= 1;
        inWriterBuffer = false;
      }
      if (releaseVerify) {
        releaseVerify();
        releaseVerify = null;
      }
      if (releaseWrite) {
        releaseWrite();
        releaseWrite = null;
      }
      if (running.get(jobId) === controller) running.delete(jobId);
      const rerunImmediate = !stopped && pendingImmediate.delete(jobId);
      if (rerunImmediate) {
        pump(jobId);
      } else if (!retryTimer && !waitingForProfile.has(store)) {
        wakeStageGates();
        pump();
      }
    }
  }

  function launch(jobId: number, immediate = false) {
    scheduled.delete(jobId);
    deferredManual.delete(jobId);
    if (
      stopped ||
      running.has(jobId) ||
      rejectedRequests.has(jobId) ||
      store.getJob(jobId)?.stage !== "shortlisted"
    )
      return;
    if (!immediate && (access.status() === "blocked" || retryTimer !== null))
      return;
    const controller = new AbortController();
    running.set(jobId, controller);
    void withModelProviderProgress(
      (waiting) => resumes.setProviderWaiting(jobId, waiting),
      () => write(jobId, controller, immediate),
    );
  }

  function pump(immediateId?: number) {
    if (stopped) return;
    if (waitingForProfile.has(store)) {
      if (immediateId !== undefined) deferredManual.set(immediateId, 0);
      return;
    }
    // While the AI account refuses calls, queued writes wait in the queue
    // instead of each failing; the periodic check starts one. The person's
    // own rewrite still goes, and reaches the service now.
    if (access.status() === "blocked") {
      if (immediateId !== undefined && !rejectedRequests.has(immediateId)) {
        access.letCallsThrough();
        if (!promoteParkedWaiter(immediateId) && !running.has(immediateId)) {
          clearTimeout(scheduled.get(immediateId));
          launch(immediateId, true);
        }
      }
      return;
    }
    if (retryTimer) {
      if (immediateId !== undefined && !rejectedRequests.has(immediateId)) {
        if (!promoteParkedWaiter(immediateId) && !running.has(immediateId)) {
          clearTimeout(scheduled.get(immediateId));
          launch(immediateId, true);
        }
      }
      return;
    }
    for (const [id, retryAt] of deferredManual) {
      if (running.has(id)) continue;
      if (retryAt > Date.now()) {
        scheduleQueueRecheck();
        continue;
      }
      const current = resumes.get(id);
      if (current?.state === "failed" && isAiAccessFailureRow(current))
        continue;
      deferredManual.delete(id);
      if (!current || current.state === "queued") {
        clearTimeout(scheduled.get(id));
        launch(id, true);
      }
    }
    if (immediateId !== undefined && !rejectedRequests.has(immediateId)) {
      if (!promoteParkedWaiter(immediateId) && !running.has(immediateId)) {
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
    }
    if (writeOnShortlist !== true) {
      if (writeOnShortlist === null && !syncWriteOnShortlistInFlight) {
        syncWriteOnShortlist();
      }
      return;
    }
    let queuedAny = false;
    let staggerIndex = 0;
    const batchLimit = Math.min(
      50,
      Math.max(
        effectiveVerifyAutoLimit() + effectiveWriteAutoLimit() + WRITER_BUFFER_SIZE,
        12,
      ),
    );
    for (const jobId of resumes.listUnwritten(batchLimit, rejectedRequests)) {
      queuedAny = true;
      if (running.has(jobId) || deferredManual.has(jobId)) continue;
      if (!scheduled.has(jobId)) {
        const delayMs =
          AUTOMATIC_START_DELAY_MS + staggerIndex * AUTOMATIC_START_STAGGER_MS;
        staggerIndex += 1;
        scheduled.set(
          jobId,
          setTimeout(() => launch(jobId, false), delayMs),
        );
      }
    }
    if (!queuedAny) probeOneRefusedWrite();
  }

  /** A job moved off Shortlisted mid-write stops writing; it resumes if it comes back. */
  function stopWritesThatLeft() {
    if (deferredManual.size === 0 && scheduled.size === 0 && running.size === 0)
      return;
    const activeIds = new Set<number>([
      ...deferredManual.keys(),
      ...scheduled.keys(),
      ...running.keys(),
    ]);
    const shortlisted = new Set(
      store
        .sql(
          `SELECT id FROM jobs WHERE stage = 'shortlisted'
         AND id IN (SELECT value FROM json_each(?))`,
        )
        .all(JSON.stringify([...activeIds]))
        .map((row) => (row as { id: number }).id),
    );
    for (const id of [...deferredManual.keys()]) {
      if (!shortlisted.has(id)) deferredManual.delete(id);
    }
    for (const [jobId, timer] of [...scheduled]) {
      if (shortlisted.has(jobId)) continue;
      clearTimeout(timer);
      scheduled.delete(jobId);
    }
    for (const [jobId, controller] of running) {
      if (!shortlisted.has(jobId)) controller.abort();
    }
  }

  /**
   * Resumes the AI account refused go back in the queue once real provider
   * access is confirmed (`access.status() === "available"`). When automatic
   * shortlist writing is disabled, only explicit in-session requests are
   * recovered so other refused rows are never silently cleared to `queued`.
   */
  function retryRefusedWrites(): boolean {
    if (
      stopped ||
      waitingForProfile.has(store) ||
      profileHasEvidence === false ||
      access.status() !== "available" ||
      writeOnShortlist === null
    ) {
      return false;
    }
    let requeued = false;
    if (writeOnShortlist === true) {
      for (const { jobId, error, failure } of resumes.listFailed()) {
        if (
          isAiAccessFailureRow({ error, failure }) &&
          resumes.requeueFailed(jobId)
        ) {
          requeued = true;
        }
      }
    } else {
      for (const jobId of deferredManual.keys()) {
        if (running.has(jobId)) continue;
        if (store.getJob(jobId)?.stage !== "shortlisted") continue;
        const current = resumes.get(jobId);
        if (
          current?.state === "failed" &&
          isAiAccessFailureRow(current) &&
          resumes.requeueFailed(jobId)
        ) {
          requeued = true;
        }
      }
    }
    if (requeued) pump();
    return requeued;
  }

  /**
   * Cold launch starts with `access.status() === "unknown"`. When automatic
   * shortlist writing is enabled and no unwritten job is queued or running to
   * exercise the provider, probe at most one oldest refused write once so
   * earlier refused work is not stranded after the user fixes their account or
   * model settings — without silently clearing or blanket-retrying the rest.
   */
  function probeOneRefusedWrite(): boolean {
    if (
      stopped ||
      retryTimer !== null ||
      waitingForProfile.has(store) ||
      profileHasEvidence !== true ||
      writeOnShortlist !== true ||
      access.status() !== "unknown" ||
      unknownAccessProbeDone ||
      running.size > 0 ||
      scheduled.size > 0 ||
      resumes.listUnwritten(1, rejectedRequests).length > 0
    ) {
      return false;
    }
    const refused = resumes
      .listFailed()
      .find((row) => isAiAccessFailureRow(row));
    if (!refused) return false;
    unknownAccessProbeDone = true;
    if (!resumes.requeueFailed(refused.jobId)) return false;
    clearTimeout(scheduled.get(refused.jobId));
    launch(refused.jobId, false);
    return running.has(refused.jobId);
  }

  /** The check while the account refuses: one waiting write, started now. */
  function checkWithOneWrite(): boolean {
    if (
      stopped ||
      waitingForProfile.has(store) ||
      profileHasEvidence === false ||
      running.size > 0
    ) {
      return false;
    }
    if (writeOnShortlist === null) {
      if (!syncWriteOnShortlistInFlight) syncWriteOnShortlist();
      return false;
    }
    if (writeOnShortlist === false) {
      for (const [id, retryAt] of deferredManual) {
        if (retryAt > Date.now()) continue;
        if (store.getJob(id)?.stage !== "shortlisted") continue;
        const current = resumes.get(id);
        if (current?.state === "failed" && isAiAccessFailureRow(current)) {
          if (!resumes.requeueFailed(id)) continue;
          clearTimeout(scheduled.get(id));
          launch(id, true);
          return running.has(id);
        }
        if (!current || current.state === "queued") {
          clearTimeout(scheduled.get(id));
          launch(id, true);
          return running.has(id);
        }
      }
      return false;
    }
    const refused = resumes
      .listFailed()
      .find((row) => isAiAccessFailureRow(row));
    if (refused && !resumes.requeueFailed(refused.jobId)) return false;
    const jobId =
      refused?.jobId ?? resumes.listUnwritten(1, rejectedRequests)[0];
    if (jobId === undefined) return false;
    clearTimeout(scheduled.get(jobId));
    launch(jobId, true);
    return running.has(jobId);
  }

  // A failed or interrupted write may retain the preceding draft for Undo.
  // Its pending instruction belongs to the level that requested the edit.
  function pendingNoteForLevel(current: ReturnType<ResumeStore["get"]>) {
    if (
      current?.state !== "ready" &&
      current?.previousLevel &&
      current.previousLevel !== current.level
    )
      return null;
    return extractUserRewriteNoteFromDraft(current?.draft);
  }

  function setLevelInternal(
    jobId: number,
    level: ResumeLevel,
    options?: { preserveRewriteNote?: boolean },
  ) {
    rejectedRequests.delete(jobId);
    deferredManual.delete(jobId);
    clearTimeout(scheduled.get(jobId));
    scheduled.delete(jobId);
    if (!options?.preserveRewriteNote) {
      pendingRewriteNotes.delete(jobId);
      const existing = resumes.get(jobId);
      if (
        existing?.state === "ready" &&
        existing.draft &&
        extractUserRewriteNoteFromDraft(existing.draft) !== null
      ) {
        resumes.saveDraft(
          jobId,
          stripPendingUserRewriteNote(existing.draft),
          existing.updatedAt,
        );
      }
    }
    if (level === "original") {
      pendingImmediate.delete(jobId);
      pendingRewriteNotes.delete(jobId);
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

  function setLevel(jobId: number, level: ResumeLevel) {
    return setLevelInternal(jobId, level);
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
      waitingForProfile.delete(store);
      writeOnShortlist = null;
      lastResolvedWriteOnShortlist = null;
      profileHasEvidence = null;
      unknownAccessProbeDone = false;
      resumes.requeue();
      unsubscribe = store.onChange((change) => {
        if (change.cause === "settings") {
          writeOnShortlist = null;
          syncWriteOnShortlist();
          return;
        }
        if (change.cause === "application") {
          wakeStageGates();
          // A send found not to have gone can leave its resume to write again.
          if (change.deliveryChanged) pump();
          return;
        }
        if (change.cause === "profile") {
          const hadNoEvidence = profileHasEvidence === false;
          profileRevision++;
          waitingForProfile.delete(store);
          wakeStageGates();
          if (hadNoEvidence) {
            profileHasEvidence = null;
            syncWriteOnShortlist();
          } else if (!retryRefusedWrites()) {
            pump();
          }
          return;
        }
        if (change.cause === "found" || change.cause === "fit") return;
        if (!change.stages.includes("shortlisted")) return;
        stopWritesThatLeft();
        pump();
      });
      unsubscribeApplyActivity =
        deps.onApplyActivityChange?.((active) => {
          if (!stopped && !active) wakeStageGates();
        }) ?? null;
      const stopHearing = access.onChange((status) => {
        if (status === "blocked") {
          for (const timer of scheduled.values()) clearTimeout(timer);
          scheduled.clear();
          deferAllGateWaiters();
          return;
        }
        if (status !== "available") return;
        accessRecovery++;
        unknownAccessProbeDone = false;
        wakeStageGates();
        if (!retryRefusedWrites()) pump();
      });
      const stopChecking = access.onRecheck(checkWithOneWrite, ["writing"]);
      stopWatchingAccess = () => {
        stopHearing();
        stopChecking();
      };
      // Wait for settings to resolve before touching refused rows: on cold
      // launch `access.status()` is unknown and automatic writing may be off.
      syncWriteOnShortlist();
    },

    stop() {
      stopped = true;
      waitingForProfile.delete(store);
      writeOnShortlist = null;
      lastResolvedWriteOnShortlist = null;
      profileHasEvidence = null;
      unknownAccessProbeDone = false;
      writeOnShortlistRead++;
      syncWriteOnShortlistInFlight = false;
      pendingImmediate.clear();
      deferredManual.clear();
      pendingRewriteNotes.clear();
      for (const [jobId, lease] of runningLeases) {
        resumes.releaseWriteLease(jobId, lease);
      }
      runningLeases.clear();
      unsubscribe?.();
      unsubscribe = null;
      unsubscribeApplyActivity?.();
      unsubscribeApplyActivity = null;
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
      deferredManual.delete(jobId);
      clearTimeout(scheduled.get(jobId));
      scheduled.delete(jobId);
      pendingImmediate.delete(jobId);
      pendingRewriteNotes.delete(jobId);
      const restored = resumes.undoLevel(jobId, changeId);
      running.get(jobId)?.abort();
      return restored;
    },
    undoChange(jobId: number, changeId: string) {
      return resumes.undoChange(jobId, changeId);
    },

    /** Writes a failed or finished resume again at its own level. */
    rewrite(jobId: number, expectedFailedAt?: string) {
      const current = resumes.get(jobId);
      // A delayed batch click must never replace a newer draft or retry a different outcome.
      if (
        expectedFailedAt !== undefined &&
        (current?.state !== "failed" ||
          current.updatedAt !== expectedFailedAt ||
          store.getJob(jobId)?.stage !== "shortlisted")
      )
        throw new Error("This job changed since the list was loaded.");
      if (!current) {
        pump(jobId);
        return null;
      }
      const persistedNote = pendingNoteForLevel(current);
      if (persistedNote) {
        pendingRewriteNotes.set(jobId, persistedNote);
      }
      // Retry a parked request on the existing row. Replacing its level
      // would also replace the Undo captured before the interrupted rewrite.
      if (current.state === "queued") {
        rejectedRequests.delete(jobId);
        pump(jobId);
        return resumes.get(jobId);
      }
      if (current.state === "failed") {
        rejectedRequests.delete(jobId);
        if (
          resumes.requeueFailed(jobId, {
            recheckPosting: Boolean(current.postingResult),
            releaseDailyOwnership: true,
          })
        ) {
          pump(jobId);
          return resumes.get(jobId);
        }
      }
      return setLevelInternal(jobId, current.level, {
        preserveRewriteNote: true,
      });
    },

    /** Writes a job's resume again at its own level with a direct user instruction. */
    rewriteWithNote(jobId: number, note: string) {
      const trimmed = note.trim();
      const current = resumes.get(jobId);
      if (trimmed) {
        pendingRewriteNotes.set(jobId, trimmed);
        if (current?.state === "ready" && current.draft) {
          resumes.saveDraft(
            jobId,
            attachUserRewriteNoteToDraft(current.draft, trimmed),
            current.updatedAt,
          );
        }
      } else {
        pendingRewriteNotes.delete(jobId);
      }
      return this.rewrite(jobId);
    },

    async approve(jobId: number, expectedUpdatedAt?: string) {
      const resume = resumes.get(jobId);
      if (!resume || resume.state !== "ready") {
        throw new Error("This resume is still being written.");
      }
      if (resume.level === "aggressive" && !expectedUpdatedAt) {
        throw new Error(
          "Aggressive resumes require approving the exact draft you reviewed.",
        );
      }
      if (
        expectedUpdatedAt !== undefined &&
        resume.updatedAt !== expectedUpdatedAt
      ) {
        throw new Error(
          "This resume changed since approval started. The newer draft was kept; read it before approving.",
        );
      }
      const pdf = resume.draft
        ? await renderPdf(jobId, resume.draft, null)
        : null;
      return resumes.approve(
        jobId,
        pdf?.path ?? null,
        pdf?.sha256 ?? null,
        expectedUpdatedAt ?? resume.updatedAt,
      );
    },

    async exportPdf(jobId: number, targetPath: string) {
      const draft = resumes.get(jobId)?.draft;
      if (!draft) throw new Error("This job sends your imported resume file.");
      return (await renderPdf(jobId, draft, targetPath)).path;
    },

    async exportDocx(jobId: number, targetPath: string) {
      const draft = resumes.get(jobId)?.draft;
      if (!draft) throw new Error("This job sends your imported resume file.");
      if (!deps.writeResumeDocx) {
        throw new Error("Word document export is not configured.");
      }
      requireJob(jobId);
      const inputs = await deps.readInputs();
      const writtenPath = await deps.writeResumeDocx(
        buildResumeRenderDocument(inputs.profile, draft),
        targetPath,
      );
      if (!writtenPath) {
        throw new Error("The Word document could not be written.");
      }
      return writtenPath;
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

function resolveResumeAiAccessError(
  error: unknown,
): { message: string; reason?: ResumeFailureAccessReason } | null {
  const access = getAiProviderAccessFailure(error);
  if (access) {
    return {
      message: access.message,
      ...(access.owner === "person" ? { reason: access.reason } : {}),
    };
  }
  if (error instanceof PostingAiAccessError) {
    const normalized =
      error.message.trim() === NO_AI_PROVIDER_REASON
        ? AI_MODEL_NOT_CONFIGURED_MESSAGE
        : error.message;
    const reason =
      error.accessReason ?? aiProviderAccessReasonFromMessage(normalized);
    return {
      message: normalized,
      ...(reason ? { reason } : {}),
    };
  }
  const message = (
    error instanceof Error ? error.message : String(error)
  ).trim();
  if (!isAiProviderAccessMessage(message)) return null;
  const unwrapped = message.replace(/^The resume could not be written:\s*/u, "");
  const clean = isAiProviderAccessMessage(unwrapped) ? unwrapped : message;
  const normalized =
    clean === NO_AI_PROVIDER_REASON ? AI_MODEL_NOT_CONFIGURED_MESSAGE : clean;
  const reason = aiProviderAccessReasonFromMessage(normalized);
  return {
    message: normalized,
    ...(reason ? { reason } : {}),
  };
}

function describeWriterFailure(error: unknown): string {
  const access = resolveResumeAiAccessError(error);
  if (access) return access.message;
  const message = (
    error instanceof Error ? error.message : String(error)
  ).trim();
  return `The resume could not be written: ${message}`;
}
