import { withModelProviderProgress } from "@nestor/ai-providers";
import { type JobSearchStatus } from "@nestor/contracts";
import type { ActiveSearch } from "./search-run-state";
import type {
  FitRecoveryState,
  RunnerSession,
  RunnerStores,
  SearchProgressEffects,
} from "./search-runner-context";
import type { JobSearchRunnerDeps } from "../discovery/job-search-runner-contracts";

export function createSearchRunStatus(
  deps: JobSearchRunnerDeps,
  resultRows: RunnerStores["resultRows"],
  state: {
    session: RunnerSession;
    recoveryState: FitRecoveryState;
    providerWaits: Set<object>;
  },
  effects: { wakeDeferralWaiters: () => void; waitingOnApply: () => boolean },
) {
  const { session, providerWaits } = state;
  const { wakeDeferralWaiters, waitingOnApply: isApplyDeferred } = effects;
  const listeners = new Set<(status: JobSearchStatus) => void>();
  let notification: ReturnType<typeof setTimeout> | null = null;
  const status = createStatusSnapshot(deps, resultRows, state, isApplyDeferred);
  const emit = () => {
    notification = null;
    if (session.siteDirty) {
      session.siteDirty = false;
      deps.store.notify({
        cause: "sites",
        stages: [],
        ids: [],
        searchId: session.search?.id ?? null,
      });
    }
    if (!listeners.size) return;
    const value = status();
    for (const listener of listeners) {
      try {
        listener(structuredClone(value));
      } catch {
        /* A view cannot stop a search. */
      }
    }
  };
  const notify = (now = false) => {
    wakeDeferralWaiters();
    if (now) {
      if (notification) clearTimeout(notification);
      emit();
      return;
    }
    if (notification) return;
    notification = setTimeout(emit, 250);
    notification.unref();
  };
  const withProviderProgress = createProviderProgress(providerWaits, notify);
  const update = (
    run: ActiveSearch,
    increments: Parameters<typeof deps.store.searches.count>[1],
  ) => {
    if (
      run.controller.signal.aborted ||
      !run.record ||
      run.record.state !== "running"
    )
      return;
    run.record =
      deps.store.searches.count(run.record.id, increments) ?? run.record;
    session.search = run.record;
    notify();
  };
  const finish = (
    run: ActiveSearch,
    state: "done" | "stopped" | "failed",
    error: string | null = null,
  ) => {
    if (run.suspended || !run.record || run.record.state !== "running") return;
    run.record =
      deps.store.searches.finish(run.record.id, state, error) ?? run.record;
    session.search = run.record;
    if (session.active === run) session.active = null;
    run.controller.abort();
    notify(true);
    // A finished search's cached database pages are not needed by anything
    // on screen; give them back.
    deps.store.releaseMemory();
  };

  return {
    status,
    notify,
    withProviderProgress,
    update,
    finish,
    onStatus,
    clearStatus,
  };
  function onStatus(listener: (status: JobSearchStatus) => void) {
    listeners.add(listener);
    notify();
    return () => {
      listeners.delete(listener);
    };
  }
  function clearStatus() {
    if (notification) {
      clearTimeout(notification);
      notification = null;
    }
    listeners.clear();
  }
}

function createProviderProgress(
  providerWaits: Set<object>,
  notify: SearchProgressEffects["notify"],
) {
  const withProviderProgress = <T>(
    work: () => Promise<T>,
    onRequestRejected: () => void,
  ): Promise<T> => {
    const token = {};
    return withModelProviderProgress(
      (waiting) => {
        if (waiting) providerWaits.add(token);
        else providerWaits.delete(token);
        notify(true);
      },
      work,
      onRequestRejected,
    ).finally(() => {
      if (providerWaits.delete(token)) notify(true);
    });
  };
  return withProviderProgress;
}

function createStatusSnapshot(
  deps: JobSearchRunnerDeps,
  resultRows: RunnerStores["resultRows"],
  state: {
    session: RunnerSession;
    recoveryState: FitRecoveryState;
    providerWaits: Set<object>;
  },
  isApplyDeferred: () => boolean,
) {
  const { session, recoveryState, providerWaits } = state;
  const status = (): JobSearchStatus => {
    const compact = session.search
      ? resultRows.compact(session.search.id)
      : { sources: [], progress: null };
    const fits = deps.store.fitCounts();
    const deferred = deps.store.deferredFitCount();
    const fitRunning = isFitRunning(session, recoveryState);
    const waitingOnApply = Boolean(
      !session.active &&
      !recoveryState.recovery &&
      isApplyDeferred() &&
      fits.checking > 0,
    );
    const { recoveryProgress, baseProgress } = buildProgress(compact, {
      fitRunning,
      providerWaits,
      recoveryState,
    });
    return {
      fitRunning,
      fitError:
        fits.checking > 0
          ? (recoveryState.recoveryError ?? session.search?.error ?? null)
          : null,
      fitChecking: fits.checking,
      fitRechecking: fits.rechecking,
      ...(deferred > 0 ? { fitDeferred: deferred } : {}),
      ...(waitingOnApply ? { fitWaitingOnApply: true } : {}),
      ...(recoveryState.recovery &&
      !recoveryState.recovery.controller.signal.aborted &&
      recoveryState.recoveryPassScored > 0
        ? { fitPassScored: recoveryState.recoveryPassScored }
        : {}),
      search: session.search ? structuredClone(session.search) : null,
      parked: session.parked ? { ...session.parked } : null,
      ...compact,
      progress: baseProgress
        ? {
            ...baseProgress,
            ...recoveryProgress,
            ...session.active?.queueProgress?.(),
            providerWaiting: providerWaits.size > 0,
          }
        : null,
      sourceRevision: session.revision,
    };
  };
  return status;
}

function buildProgress(
  compact: { progress: JobSearchStatus["progress"] },
  state: {
    fitRunning: boolean;
    providerWaits: Set<object>;
    recoveryState: FitRecoveryState;
  },
) {
  const { fitRunning, providerWaits, recoveryState } = state;
  const recoveryProgress = recoveryState.recoveryQueue
    ? {
        fitActive: recoveryState.recoveryQueue.activeCount,
        fitQueued: recoveryState.recoveryQueue.pendingCount,
      }
    : {};
  const baseProgress =
    compact.progress ??
    (fitRunning || providerWaits.size > 0
      ? {
          httpQueued: 0,
          httpActive: 0,
          browserQueued: 0,
          browserActive: 0,
          processing: 0,
          fitQueued: 0,
          fitActive: 0,
          needsYou: 0,
          failed: 0,
          partial: 0,
        }
      : null);
  return { recoveryProgress, baseProgress };
}

function isFitRunning(session: RunnerSession, recoveryState: FitRecoveryState) {
  return Boolean(
    (session.active && !session.active.controller.signal.aborted) ||
    (recoveryState.recovery &&
      !recoveryState.recovery.controller.signal.aborted),
  );
}
