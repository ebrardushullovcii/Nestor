import type { CheckRepliesResult, ReplyCheckState } from "@nestor/contracts";
import { createTrackerStore } from "@nestor/db/job-store";
import type {
  CheckRepliesOptions,
  ReplyCheckServiceDeps,
} from "./reply-check-contracts";
import { executeReplyCheck } from "./execute-reply-check";

export type {
  CheckRepliesOptions,
  ReplyCheckServiceDeps,
} from "./reply-check-contracts";

/**
 * Common workflow service for checking incoming employer replies from the already
 * signed-in embedded mailbox for real tracked applications.
 *
 * Purely callable (no background timers enabled here) so both the UI/Assistant
 * "Check replies" action and the scheduler share the exact same entry point.
 */
export function createReplyCheckService(deps: ReplyCheckServiceDeps) {
  const tracker = createTrackerStore(deps.store);
  const now = () => deps.now?.() ?? Date.now();
  const listeners = new Set<(state: ReplyCheckState) => void>();
  let inFlight: {
    scope: string;
    controller: AbortController;
    promise: Promise<CheckRepliesResult>;
  } | null = null;
  const lifecycle = { closing: false };

  const emit = (state: ReplyCheckState) => {
    for (const listener of [...listeners]) {
      try {
        listener(state);
      } catch {
        // Isolate subscriber errors.
      }
    }
  };

  const persistState = (state: ReplyCheckState): ReplyCheckState => {
    if (lifecycle.closing) return state;
    const saved = tracker.saveReplyCheckStatus(state);
    emit(saved);
    return saved;
  };

  // Reconcile a stale "running" row left behind by a prior crash/restart without starting work.
  const persistedOnBoot = tracker.replyCheckStatus();
  if (persistedOnBoot.status === "running") {
    tracker.saveReplyCheckStatus({
      ...persistedOnBoot,
      status: "failed",
      finishedAt: new Date(now()).toISOString(),
      error: "The previous reply check stopped before finishing.",
    });
  }

  function getStatus(): ReplyCheckState {
    const saved = tracker.replyCheckStatus();
    if (saved.status === "running" && !inFlight) {
      return { ...saved, status: "idle" };
    }
    return saved;
  }

  function stop(): boolean {
    if (!inFlight) return false;
    inFlight.controller.abort();
    return true;
  }

  return {
    checkReplies: function checkReplies(
      options: CheckRepliesOptions = {},
    ): Promise<CheckRepliesResult> {
      if (lifecycle.closing) {
        return Promise.reject(new Error("Job Finder is closing."));
      }
      if (options.signal?.aborted)
        return Promise.reject(new Error("Reply check was stopped."));
      const scope = JSON.stringify([
        options.mailboxUrl ?? null,
        [...new Set(options.jobIds)].sort((a, b) => a - b),
      ]);
      if (inFlight) {
        if (scope === inFlight.scope) return inFlight.promise;
        // A check of one company cannot fulfil an all-applications check.
        const next = () => checkReplies(options);
        return inFlight.promise.then(next, next);
      }
      const controller = new AbortController();
      const promise = executeReplyCheck(
        { deps, tracker, now, persistState, lifecycle },
        options,
        controller,
      ).finally(() => {
        if (inFlight?.controller === controller) {
          inFlight = null;
        }
      });
      inFlight = { scope, controller, promise };
      return promise;
    },
    getStatus,
    isRunning: () => inFlight !== null,
    stop,
    onStatusChange(listener: (state: ReplyCheckState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    shutdown(): void {
      lifecycle.closing = true;
      stop();
      listeners.clear();
    },
  };
}

export type ReplyCheckService = ReturnType<typeof createReplyCheckService>;
