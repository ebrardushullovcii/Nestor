import {
  isBoardTargetDue,
  type BoardCheckBoardRecord,
  type BoardCheckTarget,
  type createReplyScheduleStore,
} from "@nestor/db/job-store";
import { REPLY_CHECK_INTERVAL_MS } from "./reply-check-scheduler";

export const BOARD_CHECK_INTERVAL_MS = REPLY_CHECK_INTERVAL_MS;

export function buildBoardSummary(
  targets: readonly BoardCheckTarget[],
  byHost: ReadonlyMap<string, BoardCheckBoardRecord>,
  extraNote?: string,
): string {
  const lines = targets
    .map((target) => byHost.get(target.host)?.summaryLine ?? null)
    .filter((line): line is string => Boolean(line));
  if (extraNote) lines.push(extraNote);
  return lines.join("\n");
}

export function advanceBoardScheduleIfCovered(input: {
  schedule: ReturnType<typeof createReplyScheduleStore>;
  targets: readonly BoardCheckTarget[];
  skippedHosts: ReadonlySet<string>;
  byHost: ReadonlyMap<string, BoardCheckBoardRecord>;
  at: number;
}): { covered: boolean; allAvailable: boolean; earliestNext: number | null } {
  const { schedule, targets, skippedHosts, byHost, at } = input;
  let earliestNext: number | null = null;
  let allAvailable = true;
  let evaluated = 0;
  for (const target of targets) {
    if (skippedHosts.has(target.host)) continue;
    evaluated += 1;
    const state = byHost.get(target.host);
    if (
      !state ||
      isBoardTargetDue(target, state, at) ||
      state.nextCheckAt === null
    ) {
      return { covered: false, allAvailable: false, earliestNext: null };
    }
    if (state.status !== "available") allAvailable = false;
    earliestNext =
      earliestNext === null
        ? state.nextCheckAt
        : Math.min(earliestNext, state.nextCheckAt);
  }
  const next = earliestNext ?? at + BOARD_CHECK_INTERVAL_MS;
  const ok = evaluated === 0 ? true : allAvailable;
  schedule.finish(at, next, ok);
  return { covered: true, allAvailable: ok, earliestNext: next };
}
export function updateBoardSweepProgress(
  {
    schedule,
    targets,
    skippedHosts,
    byHost,
    now,
    notifyTracker,
  }: {
    schedule: ReturnType<typeof createReplyScheduleStore>;
    targets: readonly BoardCheckTarget[];
    skippedHosts: ReadonlySet<string>;
    byHost: Map<string, BoardCheckBoardRecord>;
    now: () => number;
    notifyTracker: () => void;
  },
  host: string,
) {
  const updated = schedule.getBoard(host);
  if (updated) byHost.set(host, updated);
  // Persist partial results and advance next_check_at as soon as all active
  // targets are covered so a late abort, pause, or restart never re-runs them.
  const combinedSummary = buildBoardSummary(targets, byHost);
  if (combinedSummary) schedule.saveBoardSummary(combinedSummary);
  advanceBoardScheduleIfCovered({
    schedule,
    targets,
    skippedHosts,
    byHost,
    at: now(),
  });
  notifyTracker();
}

export function planBoardSweep({
  schedule,
  targets,
  trigger,
  now,
  notifyTracker,
}: {
  schedule: ReturnType<typeof createReplyScheduleStore>;
  targets: BoardCheckTarget[];
  trigger: "manual" | "scheduled";
  now: () => number;
  notifyTracker: () => void;
}) {
  const byHost = new Map<string, BoardCheckBoardRecord>(
    schedule.listBoards().map((row) => [row.host, row]),
  );
  const checkStartAt = now();
  const dueTargets =
    trigger === "scheduled"
      ? targets.filter((target) =>
          isBoardTargetDue(target, byHost.get(target.host), checkStartAt),
        )
      : targets;

  if (!dueTargets.length) {
    const summary = buildBoardSummary(targets, byHost);
    if (summary) schedule.saveBoardSummary(summary);
    const { allAvailable } = advanceBoardScheduleIfCovered({
      schedule,
      targets,
      skippedHosts: new Set(),
      byHost,
      at: checkStartAt,
    });
    notifyTracker();
    return { allAvailable };
  }

  return { byHost, dueTargets };
}
