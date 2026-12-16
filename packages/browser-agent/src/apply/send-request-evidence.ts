import type { ApplicationAfterPressObservation } from "@nestor/contracts";
import type { ApplyAgentConfig } from "./types";

type PriorSiteSendOutcomeEntry = Awaited<
  ReturnType<NonNullable<ApplyAgentConfig["readPriorSiteSendOutcomes"]>>
>[number];

export function formatSendRequestProblem(
  request: ApplicationAfterPressObservation["requests"][number],
): string {
  if (request.failure !== null) {
    return request.status !== null
      ? `${request.method} ${request.path} -> transport failure: ${request.failure} (after HTTP ${request.status})`
      : `${request.method} ${request.path} -> transport failure: ${request.failure}`;
  }
  return `${request.method} ${request.path} -> HTTP ${request.status}`;
}

export function countPriorOriginFailedSends(
  outcomes: readonly PriorSiteSendOutcomeEntry[] | undefined,
): number {
  if (!outcomes?.length) return 0;
  // Collapse multiple outcome rows belonging to one consumed send ID
  // (e.g. an initial failure/uncertain row plus its resolution row) to that
  // send's latest settled outcome.
  const latestOutcomeBySend = new Map<
    string,
    PriorSiteSendOutcomeEntry["outcome"]
  >();
  for (const entry of outcomes) {
    const sendKey = entry.sendCallId
      ? `send:${entry.sendCallId}`
      : entry.idempotencyKey
        ? `send:${entry.idempotencyKey}`
        : entry.preflightId
          ? `preflight:${entry.preflightId}`
          : [
              entry.applicationId ?? "",
              entry.postingUrl ?? "",
              entry.attemptedAt,
            ].join("|");
    const prior = latestOutcomeBySend.get(sendKey);
    if (
      !prior ||
      entry.outcome === "submitted" ||
      (prior === "outcome_uncertain" && entry.outcome === "not_submitted")
    ) {
      latestOutcomeBySend.set(sendKey, entry.outcome);
    }
  }
  let failed = 0;
  for (const outcome of latestOutcomeBySend.values()) {
    if (outcome === "not_submitted") failed += 1;
  }
  return failed;
}
