import type { runReplyCheckAgent } from "@nestor/browser-agent";
import type {
  CheckRepliesResult,
  ReplyCheckAmbiguous,
  ReplyCheckState,
  ReplyCheckUpdateSummary,
} from "@nestor/contracts";
import { isVerificationMailboxUrl } from "@nestor/core/run-trace";
import type {
  CheckRepliesOptions,
  ReplyCheckExecution,
} from "./reply-check-contracts";

export function plural(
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
  /** Applications sent outside Nestor this check newly found. */
  earlierFound?: number;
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
  const found = [
    receiptsFound > 0
      ? `Found receipts for ${plural(receiptsFound, "sent application")}.`
      : null,
    input.earlierFound
      ? `Found ${plural(input.earlierFound, "application")} you sent outside Nestor.`
      : null,
  ].filter((part) => part !== null);
  if (updates.length === 0 && ambiguous.length === 0 && statusNote) {
    return [
      statusNote,
      ...(earlierWaiting > 0 ? [parts.at(-1)] : []),
      ...found,
    ].join(" ");
  }
  parts.push(...found);
  return parts.join(" ");
}

export function createUnavailableReplyResult(
  persistState: ReplyCheckExecution["persistState"],
  now: () => number,
  startedAt: string,
) {
  return (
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
}

export function recordReplyCheckResult(
  { tracker, now, persistState }: ReplyCheckExecution,
  options: CheckRepliesOptions,
  agentResult: Awaited<ReturnType<typeof runReplyCheckAgent>>,
  {
    trigger,
    eligible,
    startedAt,
    timeZone,
    lastMailboxUrl,
    earlierFound,
    resolvedMailboxUrl,
    finishUnavailable,
  }: {
    trigger: NonNullable<CheckRepliesOptions["trigger"]>;
    eligible: ReturnType<
      ReplyCheckExecution["tracker"]["eligibleApplicationsForReplyCheck"]
    >;
    startedAt: string;
    timeZone: string;
    lastMailboxUrl: string | null;
    earlierFound: number;
    resolvedMailboxUrl: string;
    finishUnavailable: ReturnType<typeof createUnavailableReplyResult>;
  },
): CheckRepliesResult {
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
    earlierFound,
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
}
