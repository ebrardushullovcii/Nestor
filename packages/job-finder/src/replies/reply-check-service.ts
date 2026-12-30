import {
  getAiProviderAccessFailure,
  withModelUsageContext,
  type JobFinderAiClient,
} from "@nestor/ai-providers";
import {
  createApplyPageHands,
  runReplyCheckAgent,
  webmailUrlForEmail,
} from "@nestor/browser-agent";
import type { BrowserSessionRuntime } from "@nestor/browser-runtime";
import {
  intendedAccountEmail,
  type CheckRepliesResult,
  type ReplyCheckAmbiguous,
  type ReplyCheckState,
  type ReplyCheckUpdateSummary,
} from "@nestor/contracts";
import { isVerificationMailboxUrl } from "@nestor/core/run-trace";
import type { JobFinderRepository } from "@nestor/db";
import { createTrackerStore, type JobStore } from "@nestor/db/job-store";
import { toApplyLlmClient } from "../applying/agent-application-preparation";

/** `ai_usage.purpose` for every model call a reply check makes. */
export const REPLY_CHECK_USAGE_PURPOSE = "reply_check";

export interface CheckRepliesOptions {
  /** Who invoked this check: user/assistant ("manual") or the scheduler ("scheduled"). */
  trigger?: "manual" | "scheduled";
  /** Optional subset of tracked job IDs; omit to inspect all eligible sent applications. */
  jobIds?: readonly number[];
  /** Optional explicit mailbox URL (e.g. a local replica mailbox or specific signed-in account). */
  mailboxUrl?: string | null;
  /** Optional abort signal for cancellation. */
  signal?: AbortSignal;
}

export interface ReplyCheckServiceDeps {
  store: JobStore;
  repository: Pick<JobFinderRepository, "getProfile">;
  browser: Pick<BrowserSessionRuntime, "withTaskPage">;
  aiClient: Pick<JobFinderAiClient, "chatWithTools" | "getStatus">;
  /**
   * An open webmail tab to start from, if any. Without one the check reopens
   * the mailbox that last worked, else the webmail for the intended address.
   */
  resolveMailboxUrl?: () => string | null | Promise<string | null>;
  connectivity?: { isOnline(): boolean };
  waitForBrowserReady?: () => Promise<void>;
  onExplicitUserStart?: () => void;
  now?: () => number;
}

function plural(
  count: number,
  singular: string,
  pluralForm = `${singular}s`,
): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function summarizeCheckResult(input: {
  updates: readonly ReplyCheckUpdateSummary[];
  ambiguous: readonly ReplyCheckAmbiguous[];
  statusNote: string | null;
  /** Replies from earlier checks still waiting for the person to pick a role. */
  earlierWaiting: number;
  /** Sent applications whose receipt email this check newly found. */
  receiptsFound?: number;
}): string {
  const { updates, ambiguous, statusNote, earlierWaiting } = input;
  const receiptsFound = input.receiptsFound ?? 0;
  const parts: string[] = [];
  if (updates.length > 0) {
    parts.push(`Updated ${plural(updates.length, "application")}.`);
  } else if (!ambiguous.length) {
    parts.push("No new employer replies found.");
  }
  if (ambiguous.length > 0) {
    parts.push(
      `${plural(ambiguous.length, "email")} could match multiple roles and ${ambiguous.length === 1 ? "was" : "were"} left unchanged.`,
    );
  }
  if (earlierWaiting > 0) {
    parts.push(
      `${plural(earlierWaiting, "earlier reply", "earlier replies")} still ${earlierWaiting === 1 ? "needs" : "need"} a role.`,
    );
  }
  const receipts =
    receiptsFound > 0
      ? `Found receipts for ${plural(receiptsFound, "sent application")}.`
      : null;
  if (updates.length === 0 && ambiguous.length === 0 && statusNote) {
    return [
      statusNote,
      ...(earlierWaiting > 0 ? [parts.at(-1)] : []),
      ...(receipts ? [receipts] : []),
    ].join(" ");
  }
  if (receipts) parts.push(receipts);
  return parts.join(" ");
}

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
  let closing = false;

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
    if (closing) return state;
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

  async function executeCheck(
    options: CheckRepliesOptions,
    controller: AbortController,
  ): Promise<CheckRepliesResult> {
    const trigger = options.trigger ?? "manual";
    const signal = options.signal
      ? AbortSignal.any([controller.signal, options.signal])
      : controller.signal;
    const startedAtMs = now();
    const startedAt = new Date(startedAtMs).toISOString();

    const finishUnavailable = (
      availability: NonNullable<ReplyCheckState["availability"]>,
      summary: string,
      checkedApplications = 0,
      status: ReplyCheckState["status"] = "unavailable",
    ): CheckRepliesResult => {
      const state = persistState({
        status,
        startedAt,
        finishedAt: new Date(now()).toISOString(),
        checkedApplications,
        updatedApplications: 0,
        addedEvents: 0,
        updatedEvents: 0,
        ambiguousCount: 0,
        undoId: null,
        availability,
        summary,
        error: status === "failed" ? summary : null,
      });
      return {
        ...state,
        undoId: null,
        undoCount: 0,
        updates: [],
        ambiguous: [],
      };
    };

    const eligible = tracker.eligibleApplicationsForReplyCheck(options.jobIds);
    if (eligible.length === 0) {
      return finishUnavailable(
        "no_applications",
        "No sent applications to check yet.",
        0,
        "completed",
      );
    }

    if (deps.connectivity && !deps.connectivity.isOnline()) {
      return finishUnavailable(
        "unavailable",
        "You're offline. Reconnect, then check replies again.",
        eligible.length,
      );
    }

    if (!deps.browser.withTaskPage) {
      return finishUnavailable(
        "unavailable",
        "Open the built-in browser to check your mailbox for replies.",
        eligible.length,
      );
    }

    const aiStatus = deps.aiClient.getStatus("apply");
    const llmClient = toApplyLlmClient(deps.aiClient);
    if (!aiStatus.ready || !llmClient) {
      return finishUnavailable(
        "ai_unavailable",
        "AI is unavailable right now. Check AI access in Settings, then try again.",
        eligible.length,
      );
    }

    const previous = tracker.replyCheckStatus();
    persistState({
      status: "running",
      startedAt,
      finishedAt: null,
      checkedApplications: eligible.length,
      updatedApplications: 0,
      addedEvents: 0,
      updatedEvents: 0,
      ambiguousCount: 0,
      undoId: null,
      availability: null,
      summary: `Checking replies for ${plural(eligible.length, "application")}…`,
      error: null,
    });

    try {
      if (trigger === "manual") {
        deps.onExplicitUserStart?.();
      }
      await deps.waitForBrowserReady?.();
      signal.throwIfAborted();

      const profile = await deps.repository.getProfile();
      signal.throwIfAborted();

      const candidateEmail = intendedAccountEmail(profile);
      const memory = tracker.replyCheckMemory();
      const resolvedMailboxUrl =
        options.mailboxUrl?.trim() ||
        (await deps.resolveMailboxUrl?.())?.trim() ||
        memory.mailboxUrl ||
        webmailUrlForEmail(candidateEmail);
      let lastMailboxUrl: string | null = null;

      const timeZone =
        profile.timeZone?.trim() ||
        Intl.DateTimeFormat().resolvedOptions().timeZone ||
        "UTC";
      const candidateName =
        profile.preferredDisplayName?.trim() ||
        profile.fullName?.trim() ||
        [profile.firstName, profile.lastName]
          .filter(Boolean)
          .join(" ")
          .trim() ||
        null;

      // Reply checks run on the apply model but are their own work in usage.
      const { value: agentResult } = await withModelUsageContext(
        { purpose: REPLY_CHECK_USAGE_PURPOSE },
        () =>
          deps.browser.withTaskPage!(
            {
              url: resolvedMailboxUrl,
              label: "Checking mailbox for employer replies",
              signal,
              privatePage: true,
            },
            async (mechanics, taskSignal) => {
              const value = await runReplyCheckAgent({
                hands: createApplyPageHands(mechanics),
                llmClient,
                mailboxUrl: resolvedMailboxUrl,
                candidateName,
                candidateEmail,
                applications: eligible,
                nowIso: new Date(now()).toISOString(),
                timeZone,
                lastCompletedCheckAt: memory.lastCompletedCheckAt,
                isMessageProcessed: (message) =>
                  tracker.isReplyMessageProcessed(message, timeZone),
                onMailboxUrl: (url) => {
                  lastMailboxUrl = url;
                },
                signal: taskSignal,
                modelContextWindowTokens:
                  aiStatus.modelContextWindowTokens ?? undefined,
              });
              taskSignal.throwIfAborted();
              return { value, keepOpen: false };
            },
          ),
      );

      signal.throwIfAborted();

      if (agentResult.mailboxStatus === "signed_out") {
        return finishUnavailable(
          "signed_out",
          agentResult.statusNote ??
            "Your mailbox is signed out in Nestor's browser. Sign in under Browser, then check replies again.",
          eligible.length,
        );
      }

      if (agentResult.mailboxStatus === "unavailable") {
        return finishUnavailable(
          "unavailable",
          agentResult.statusNote ??
            "Couldn't read your mailbox right now. Open Browser to check it, then try again.",
          eligible.length,
        );
      }

      const applied = tracker.applyReplyFindings({
        findings: agentResult.findings,
        automatic: trigger === "scheduled",
        now: now(),
        timeZone,
      });
      const receiptsFound = tracker.recordMailboxReceipts({
        receipts: agentResult.receipts ?? [],
        applications: eligible,
        now: now(),
      });

      // Remember a real webmail that opened signed in (never a local replica),
      // and when a check of every sent application last read it.
      const workedMailbox = [lastMailboxUrl, resolvedMailboxUrl].find(
        (url): url is string =>
          typeof url === "string" && isVerificationMailboxUrl(url),
      );
      const coveredAll =
        !options.jobIds?.length ||
        tracker.eligibleApplicationsForReplyCheck().length === eligible.length;
      tracker.saveReplyCheckMemory({
        mailboxUrl: workedMailbox ?? null,
        fullCheckStartedAt: coveredAll ? startedAt : null,
      });

      // Replies the person already assigned or dismissed are not listed
      // again; earlier ones still waiting stay until the person settles them.
      const ambiguous = tracker.recordAmbiguousReplies({
        items: agentResult.ambiguous,
        timeZone,
        now: now(),
      });
      tracker.applyNoResponseAutomation(now());
      const waiting = tracker.replyCheckStatus().possibleMatches?.length ?? 0;
      const summary = summarizeCheckResult({
        updates: applied.updates,
        ambiguous,
        statusNote: agentResult.statusNote,
        earlierWaiting: Math.max(0, waiting - ambiguous.length),
        receiptsFound,
      });

      const state = persistState({
        status: "completed",
        startedAt,
        finishedAt: new Date(now()).toISOString(),
        checkedApplications: eligible.length,
        updatedApplications: applied.updatedApplications,
        addedEvents: applied.addedEvents,
        updatedEvents: applied.updatedEvents,
        ambiguousCount: ambiguous.length,
        undoId: applied.undoId,
        availability: "available",
        summary,
        error: null,
      });

      return {
        ...state,
        undoId: applied.undoId,
        undoCount: applied.undoCount,
        updates: applied.updates,
        // The message identity is hashed, never handed on.
        ambiguous: ambiguous.map(({ candidateJobIds, company, reason }) => ({
          candidateJobIds,
          company,
          reason,
        })),
      };
    } catch (error) {
      if (signal.aborted || closing) {
        if (trigger === "scheduled") {
          // Turning the switch off, pausing or sleeping is not a mailbox
          // error. Keep the previous result and its review link intact.
          persistState(previous);
          return {
            ...previous,
            status: "idle",
            summary: "Reply check was stopped.",
            updatedApplications: 0,
            addedEvents: 0,
            updatedEvents: 0,
            ambiguousCount: 0,
            undoId: null,
            undoCount: 0,
            updates: [],
            ambiguous: [],
          };
        }
        return finishUnavailable(
          "unavailable",
          "Reply check was stopped.",
          eligible.length,
          "failed",
        );
      }
      if (getAiProviderAccessFailure(error)) {
        return finishUnavailable(
          "ai_unavailable",
          "AI access was refused. Check your AI account in Settings, then try again.",
          eligible.length,
          "unavailable",
        );
      }
      return finishUnavailable(
        "unavailable",
        "Couldn't finish checking your mailbox. Open Browser to verify you're signed in, then try again.",
        eligible.length,
        "failed",
      );
    }
  }

  return {
    checkReplies: function checkReplies(
      options: CheckRepliesOptions = {},
    ): Promise<CheckRepliesResult> {
      if (closing) {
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
      const promise = executeCheck(options, controller).finally(() => {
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
      closing = true;
      stop();
      listeners.clear();
    },
  };
}

export type ReplyCheckService = ReturnType<typeof createReplyCheckService>;
