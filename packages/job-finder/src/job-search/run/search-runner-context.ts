import {
  type JobDiscoveryTarget,
  type JobSearchRecord,
  type JobSearchSettingsInput,
  type SourceInventory,
} from "@nestor/contracts";
import type {
  createJobSitesStore,
  createSearchSourcesStore,
  createSourceAccessStore,
} from "@nestor/db/job-store";
import type { createFitRequests } from "../fit-queue";
import type {
  ActiveSearch,
  FitQueue,
  PendingRateLimitContinuation,
} from "./search-run-state";
import { type SourceWork } from "./source-work";
import type {
  JobSearchContext,
  JobSearchRunnerDeps,
} from "../discovery/job-search-runner-contracts";

export interface RunnerSession {
  search: JobSearchRecord | null;
  active: ActiveSearch | null;
  revision: number;
  siteDirty: boolean;
  parked: ParkedSearch | null;
  rateLimitContinuation: ReturnType<typeof setTimeout> | null;
}

export type ParkedSearch = {
  owner: "person" | "nestor";
  requestRejected?: true;
  message: string;
  providerMessage: string | null;
};

export interface RunnerFitState {
  continuation: {
    timer: ReturnType<typeof setTimeout>;
    delay: number;
    selected: Set<number> | null;
  } | null;
  deferredSelection: Set<number> | null;
  refusedSelection: Set<number> | null;
  fitRetryDelay: number;
  fitRequestRejected: boolean;
  fitRefused: boolean;
  visibleIds: readonly number[];
  /** The person pressed Stop. Seeing a job no longer has its earlier score
   * checked again until they ask for scoring or start a search. */
  viewScoringStopped: boolean;
}

export interface FitRecoveryState {
  recovery: {
    controller: AbortController;
    result: Promise<number>;
    revision: string;
    selected: Set<number> | null;
  } | null;
  recoveryQueue: FitQueue | null;
  recoveryBackgroundIds: Set<number> | null;
  recoveryRefreshRequested: boolean;
  recoveryPassScored: number;
  recoveryError: string | null;
}

export interface RunnerStores {
  siteRows: ReturnType<typeof createJobSitesStore>;
  resultRows: ReturnType<typeof createSearchSourcesStore>;
  access: ReturnType<typeof createSourceAccessStore>;
}

export interface RunnerFitLifetime {
  fitLifetime: AbortController;
  sentFits: ReturnType<typeof createFitRequests>;
}

export type ScoreUnscored = (
  trigger?: boolean | "accessRecheck",
  requested?: readonly number[],
) => Promise<number>;

export type ForcedSearch = {
  targets: JobDiscoveryTarget[];
  full?: boolean;
  continueFrom?: string;
  rateLimitContinuation?: {
    resumedAt: number;
    entries: readonly PendingRateLimitContinuation[];
  };
};
export type SearchExecution = {
  ids: ReadonlySet<string>;
  full: boolean;
  freshStart?: boolean;
  fullIds?: ReadonlySet<string>;
  rateLimitContinuation?: ForcedSearch["rateLimitContinuation"];
};
export interface SearchExecutionCounters {
  fitError: string | null;
  providerAccessError: string | null;
  enqueued: number;
}
export type BeginSearch = (
  input: JobSearchSettingsInput,
  forced?: ForcedSearch,
  resume?: JobSearchRecord,
) => Promise<JobSearchRecord>;
export type ExecuteSearch = (
  run: ActiveSearch,
  context: JobSearchContext,
  targets: JobDiscoveryTarget[],
  forced: SearchExecution,
) => Promise<void>;
export interface SearchProgressEffects {
  notify: (now?: boolean) => void;
  update: (
    run: ActiveSearch,
    increments: Parameters<
      JobSearchRunnerDeps["store"]["searches"]["count"]
    >[1],
  ) => void;
  finish: (
    run: ActiveSearch,
    state: "done" | "stopped" | "failed",
    error?: string | null,
  ) => void;
}
export interface SearchStatusEffects extends SearchProgressEffects {
  withProviderProgress: <T>(
    work: () => Promise<T>,
    onRequestRejected: () => void,
  ) => Promise<T>;
}
export interface FitAccessEffects {
  fitAccessBlocked: () => boolean;
  noteFitFailure: (error: unknown) => string | null;
  parkRejectedRequest: () => void;
}
export interface FitScheduleEffects {
  clearFitContinuation: () => void;
  scheduleFit: (
    delay?: number,
    failedWithoutProgress?: boolean,
    selected?: Set<number> | null,
  ) => void;
  resetFitBackoff: () => void;
}
export interface FitContextEffects {
  readFitContext: (signal: AbortSignal) => Promise<JobSearchContext>;
  syncFitContextForView: (context: JobSearchContext) => boolean;
  enqueueSavedFits: (
    fits: FitQueue,
    contextChanged?: boolean,
    excludeBackground?: boolean,
  ) => void;
}
export interface RunSourceProgress {
  current: (source: SourceWork) => boolean;
  write: (source: SourceWork) => void;
  flush: () => void;
  dirty: Set<SourceWork>;
}
export interface SourceDispatchEffects {
  browserTask: (
    source: SourceWork,
    work: (signal: AbortSignal) => Promise<void>,
    kind?: "collect" | "read",
  ) => void;
  attemptFailed: (source: SourceWork, error: unknown) => void;
  markDone: (source: SourceWork) => void;
  failedSource: (source: SourceWork, message: string) => void;
  needsAccess: (
    source: SourceWork,
    message: string,
    blockedBy?: SourceInventory["blockedBy"],
    parkedHandoff?: boolean,
  ) => void;
}
export type InitialSourcePlans = {
  freshStart: boolean;
  sitesById?: ReadonlyMap<
    number,
    { lane: string; validatedInstructionId: string | null }
  >;
};
export type SearchSourceEnqueue = (
  target: JobDiscoveryTarget,
  force: boolean,
  full?: boolean,
  initial?: InitialSourcePlans,
) => void;
export interface SearchRateLimitEffects {
  scheduleRateLimitContinuation: () => void;
  clearRateLimitContinuationTimer: () => void;
}
