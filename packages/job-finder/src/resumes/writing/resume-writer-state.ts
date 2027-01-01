import type { SpeedLevel } from "@nestor/contracts";
import type { ResumeWriteLease } from "@nestor/db/job-store";
import { createAdaptiveConcurrencyLimiter } from "@nestor/core";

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
export const RESUME_PIPELINE_LIMITS: Record<SpeedLevel, ResumePipelineLimits> =
  {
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
export const WRITER_BUFFER_SIZE = 4;

export const SEARCH_RECHECK_MS = 2_000;

export const AUTOMATIC_START_DELAY_MS = 1_500;

export const AUTOMATIC_START_STAGGER_MS = 50;

/** How long a write the AI turned away waits before the queue tries again. */
export const BUSY_RETRY_MS = 30_000;

export function createResumeBookkeeping() {
  return {
    running: new Map<number, AbortController>(),
    runningLeases: new Map<number, ResumeWriteLease>(),
    pendingImmediate: new Set<number>(),
    // A manual write must survive transient interruptions even when the user
    // has opted out of automatic writing for the rest of the shortlist.
    deferredManual: new Map<number, number>(),
    pendingRewriteNotes: new Map<number, string>(),
    rejectedRequests: new Set<number>(),
    scheduled: new Map<number, ReturnType<typeof setTimeout>>(),
  };
}

export function createResumeStageState() {
  const currentSpeedLevel: SpeedLevel = "standard";
  const verifiers = createAdaptiveConcurrencyLimiter({
    // Manual writes can arrive before the first settings read has resolved.
    max: 1,
    min: 2,
  });
  const writers = createAdaptiveConcurrencyLimiter({
    max: RESUME_PIPELINE_LIMITS[currentSpeedLevel].write,
    min: 2,
  });
  return {
    currentSpeedLevel: currentSpeedLevel as SpeedLevel,
    verifiers,
    writers,
    activeAutoVerifiers: 0,
    activeAutoWriters: 0,
    pendingVerifyAcquires: 0,
    pendingWriteAcquires: 0,
    verifiedAwaitingWriter: 0,
    verifyWaiters: [] as StageWaiter[],
    writeWaiters: [] as StageWaiter[],
  };
}

export function createResumeLifecycle() {
  return {
    stopped: true,
    retryTimer: null as ReturnType<typeof setTimeout> | null,
    searchRecheckTimer: null as ReturnType<typeof setTimeout> | null,
    unsubscribe: null as (() => void) | null,
    unsubscribeApplyActivity: null as (() => void) | null,
    stopWatchingAccess: null as (() => void) | null,
  };
}

export function createResumeSettingsState() {
  return {
    profileRevision: 0,
    writeOnShortlist: null as boolean | null,
    lastResolvedWriteOnShortlist: null as boolean | null,
    profileHasEvidence: null as boolean | null,
    writeOnShortlistRead: 0,
    syncWriteOnShortlistInFlight: false,
  };
}

export function createResumeAccessState() {
  return {
    accessRecovery: 0,
    unknownAccessProbeDone: false,
  };
}

export type StageActivityLookup = {
  searchRunning: () => boolean;
  applyRunning: () => boolean;
};

export type StageWaiter = {
  jobId: number;
  tryTake: (activity: StageActivityLookup) => boolean;
  promoteImmediate: () => void;
  defer: () => void;
};

export class GateDeferredError extends Error {
  override name = "GateDeferredError";
}
