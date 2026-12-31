import type { runBoardCheckAgent } from "@nestor/browser-agent";
import { ReplyCheckFindingSchema } from "@nestor/contracts";
import { traceSafe } from "@nestor/core/run-trace";
import type {
  BoardCheckBoardRecord,
  createReplyScheduleStore,
  createTrackerStore,
} from "@nestor/db/job-store";
import { BOARD_CHECK_INTERVAL_MS } from "./board-check-schedule";

/** Confirmed signed-out boards recheck daily unless fresh sign-in or on-board apply evidence appears. */
const BOARD_SIGNED_OUT_RECHECK_INTERVAL_MS = 24 * 60 * 60 * 1_000;

function sanitizeBoardError(error: unknown): string {
  const message =
    error instanceof Error && error.message.trim()
      ? error.message.trim()
      : "Board check failed.";
  return String(traceSafe(message)).slice(0, 300);
}

interface BoardCheckResultTarget {
  host: string;
  url: string;
  displayHost: string;
  savedHistoryUrl: string | null;
  finishedAt: number;
}

export function recordBoardCheckResult(
  {
    tracker,
    schedule,
    timeZone,
  }: {
    tracker: ReturnType<typeof createTrackerStore>;
    schedule: ReturnType<typeof createReplyScheduleStore>;
    timeZone: string;
  },
  value: Awaited<ReturnType<typeof runBoardCheckAgent>>,
  {
    host,
    url,
    displayHost,
    savedHistoryUrl,
    finishedAt,
  }: BoardCheckResultTarget,
): boolean {
  if (value.boardStatus === "available") {
    const applied = tracker.applyReplyFindings({
      source: "board",
      automatic: true,
      now: finishedAt,
      timeZone,
      findings: value.findings.map(({ date, ...finding }) =>
        ReplyCheckFindingSchema.parse({
          ...finding,
          messageRef: {
            messageDate: date ?? "unknown",
            subjectKey: displayHost,
          },
        }),
      ),
    });
    const changes = applied.updatedApplications;
    const matched = new Set(value.matchedJobIds).size;
    const summaryLine = `${displayHost} · ${matched} matched, ${changes} ${changes === 1 ? "change" : "changes"}${value.ambiguousCount ? ", " + value.ambiguousCount + " unclear" : ""}`;
    schedule.recordBoardResult({
      host,
      boardUrl: url,
      historyUrl: value.historyUrl,
      status: "available",
      summaryLine,
      checkedAt: finishedAt,
      nextCheckAt: finishedAt + BOARD_CHECK_INTERVAL_MS,
      signedOutAt: null,
      matchedCount: matched,
      changesCount: changes,
      ambiguousCount: value.ambiguousCount,
      lastError: null,
    });
  } else {
    const signedOut = value.boardStatus === "signed_out";
    const summaryLine =
      displayHost + (signedOut ? " · signed out" : " · history unavailable");
    schedule.recordBoardResult({
      host,
      boardUrl: url,
      // Preserve a previously observed history URL across transient sign-outs/outages.
      historyUrl: savedHistoryUrl,
      status: value.boardStatus,
      summaryLine,
      checkedAt: finishedAt,
      nextCheckAt:
        finishedAt +
        (signedOut
          ? BOARD_SIGNED_OUT_RECHECK_INTERVAL_MS
          : BOARD_CHECK_INTERVAL_MS),
      signedOutAt: signedOut ? finishedAt : null,
      matchedCount: 0,
      changesCount: 0,
      ambiguousCount: 0,
      lastError: null,
    });
    return false;
  }
  return true;
}

export function recordBoardCheckFailure(
  schedule: ReturnType<typeof createReplyScheduleStore>,
  error: unknown,
  {
    host,
    url,
    displayHost,
    savedHistoryUrl,
    prior,
    finishedAt,
  }: BoardCheckResultTarget & { prior: BoardCheckBoardRecord | null },
): void {
  schedule.recordBoardResult({
    host,
    boardUrl: url,
    historyUrl: savedHistoryUrl,
    status: "failed",
    summaryLine: displayHost + " · check failed",
    checkedAt: finishedAt,
    nextCheckAt: finishedAt + BOARD_CHECK_INTERVAL_MS,
    signedOutAt: prior?.signedOutAt ?? null,
    matchedCount: 0,
    changesCount: 0,
    ambiguousCount: 0,
    lastError: sanitizeBoardError(error),
  });
}
