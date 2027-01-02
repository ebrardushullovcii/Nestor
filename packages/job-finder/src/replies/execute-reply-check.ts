import {
  getAiProviderAccessFailure,
  withModelUsageContext,
} from "@nestor/ai-providers";
import {
  createApplyPageHands,
  runReplyCheckAgent,
  webmailUrlForEmail,
} from "@nestor/browser-agent";
import {
  intendedAccountEmail,
  type CheckRepliesResult,
  type ReplyCheckState,
} from "@nestor/contracts";
import { toApplyLlmClient } from "../applying/preparation/agent-application-preparation";

import type {
  CheckRepliesOptions,
  ReplyCheckExecution,
  ReplyCheckServiceDeps,
} from "./reply-check-contracts";
import {
  recordReplyCheckResult,
  plural,
  createUnavailableReplyResult,
} from "./reply-check-results";

/** `ai_usage.purpose` for every model call a reply check makes. */
const REPLY_CHECK_USAGE_PURPOSE = "reply_check";

type EligibleApplications = ReturnType<
  ReplyCheckExecution["tracker"]["eligibleApplicationsForReplyCheck"]
>;
type FinishUnavailable = ReturnType<typeof createUnavailableReplyResult>;

export async function executeReplyCheck(
  run: ReplyCheckExecution,
  options: CheckRepliesOptions,
  controller: AbortController,
): Promise<CheckRepliesResult> {
  const { deps, tracker, now, persistState } = run;
  const trigger = options.trigger ?? "manual";
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  const startedAtMs = now();
  const startedAt = new Date(startedAtMs).toISOString();

  const finishUnavailable = createUnavailableReplyResult(
    persistState,
    now,
    startedAt,
  );

  const eligible = tracker.eligibleApplicationsForReplyCheck(options.jobIds);
  // A check of the whole mailbox also collects applications sent elsewhere,
  // which a new copy of Nestor has before it sent any of its own.
  const wholeMailbox = !options.jobIds?.length;
  const availability = checkReplyPrerequisites(
    deps,
    eligible,
    wholeMailbox && trigger === "manual",
    finishUnavailable,
  );
  if ("result" in availability) return availability.result;
  const { aiStatus, llmClient } = availability;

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
    summary: eligible.length
      ? `Checking replies for ${plural(eligible.length, "application")}…`
      : "Looking for applications you sent before…",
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
    let earlierFound = 0;

    const { timeZone, candidateName } = describeReplyCandidate(profile);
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
              ...(wholeMailbox
                ? {
                    earlierApplications: {
                      ...tracker.earlierApplications(),
                      save: (applications, mailRead) => {
                        const added = tracker.recordEarlierApplications(
                          applications,
                          mailRead,
                          now(),
                        );
                        earlierFound += added;
                        return {
                          added,
                          kept: tracker.earlierApplications().known,
                        };
                      },
                    },
                  }
                : {}),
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

    return recordReplyCheckResult(run, options, agentResult, {
      trigger,
      eligible,
      startedAt,
      timeZone,
      lastMailboxUrl,
      earlierFound,
      resolvedMailboxUrl,
      finishUnavailable,
    });
  } catch (error) {
    return replyCheckFailure(error, run, {
      signal,
      trigger,
      previous,
      finishUnavailable,
      eligible,
    });
  }
}

function checkReplyPrerequisites(
  deps: ReplyCheckServiceDeps,
  eligible: EligibleApplications,
  worksWithoutApplications: boolean,
  finishUnavailable: FinishUnavailable,
) {
  if (eligible.length === 0 && !worksWithoutApplications) {
    return {
      result: finishUnavailable(
        "no_applications",
        "No sent applications to check yet.",
        0,
        "completed",
      ),
    };
  }

  if (deps.connectivity && !deps.connectivity.isOnline()) {
    return {
      result: finishUnavailable(
        "unavailable",
        "You're offline. Reconnect, then check replies again.",
        eligible.length,
      ),
    };
  }

  if (!deps.browser.withTaskPage) {
    return {
      result: finishUnavailable(
        "unavailable",
        "Open the built-in browser to check your mailbox for replies.",
        eligible.length,
      ),
    };
  }

  const aiStatus = deps.aiClient.getStatus("apply");
  const llmClient = toApplyLlmClient(deps.aiClient);
  if (!aiStatus.ready || !llmClient) {
    return {
      result: finishUnavailable(
        "ai_unavailable",
        "AI is unavailable right now. Check AI access in Settings, then try again.",
        eligible.length,
      ),
    };
  }

  return { aiStatus, llmClient };
}

function replyCheckFailure(
  error: unknown,
  run: ReplyCheckExecution,
  {
    signal,
    trigger,
    previous,
    finishUnavailable,
    eligible,
  }: {
    signal: AbortSignal;
    trigger: NonNullable<CheckRepliesOptions["trigger"]>;
    previous: ReplyCheckState;
    finishUnavailable: FinishUnavailable;
    eligible: EligibleApplications;
  },
): CheckRepliesResult {
  const { persistState } = run;
  if (signal.aborted || run.lifecycle.closing) {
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
  if (error instanceof Error && error.name === "PersonBrowserOfflineError") {
    return finishUnavailable(
      "unavailable",
      error.message,
      eligible.length,
      "failed",
    );
  }
  return finishUnavailable(
    "unavailable",
    "Couldn't finish checking your mailbox. Open Browser to verify you're signed in, then try again.",
    eligible.length,
    "failed",
  );
}

function describeReplyCandidate(
  profile: Awaited<
    ReturnType<ReplyCheckServiceDeps["repository"]["getProfile"]>
  >,
) {
  const timeZone =
    profile.timeZone?.trim() ||
    Intl.DateTimeFormat().resolvedOptions().timeZone ||
    "UTC";
  const candidateName =
    profile.preferredDisplayName?.trim() ||
    profile.fullName?.trim() ||
    [profile.firstName, profile.lastName].filter(Boolean).join(" ").trim() ||
    null;

  return { timeZone, candidateName };
}
