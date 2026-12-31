import type { ReplyCheckSchedule } from "@nestor/contracts";
import type {
  createActivityControlStore,
  createReplyScheduleStore,
  JobStore,
} from "@nestor/db/job-store";

// Count from completion, including after sleep. A week away means one check.
export const REPLY_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1_000;

export interface ReplyCheckSchedulerDeps {
  store: JobStore;
  source?: "mailbox" | "board";
  isBrowserClosedByPerson: () => Promise<boolean>;
  check: (signal: AbortSignal) => Promise<boolean>;
  onChange: () => void;
}
export interface ReplyCheckSchedulerState {
  timer: ReturnType<typeof setTimeout> | undefined;
  current: AbortController | undefined;
  closed: boolean;
  suspended: boolean;
  browserClosed: boolean;
  boardActivity: boolean;
  boardActivityTimer: ReturnType<typeof setTimeout> | undefined;
}

interface ReplyCheckSchedulerContext {
  deps: ReplyCheckSchedulerDeps;
  schedule: ReturnType<typeof createReplyScheduleStore>;
  control: ReturnType<typeof createActivityControlStore>;
  lifecycle: ReplyCheckSchedulerState;
}

export async function runScheduledReplyCheck(
  context: ReplyCheckSchedulerContext,
  {
    state,
    wake,
    refreshBoardActivity,
  }: {
    state: () => ReplyCheckSchedule;
    wake: () => void;
    refreshBoardActivity: () => void;
  },
) {
  const { deps, control, lifecycle } = context;
  if (lifecycle.closed || lifecycle.suspended || lifecycle.current) return;
  const { enabled, paused, nextCheckAt } = state();
  if (!enabled || paused) return;
  if (nextCheckAt !== null && nextCheckAt > Date.now()) return wake();
  const task = new AbortController();
  lifecycle.current = task;
  lifecycle.browserClosed = false;
  let attempted = false;
  let success = false;
  const beforeNextCheckAt = nextCheckAt;
  try {
    const stopped = await deps.isBrowserClosedByPerson();
    if (task.signal.aborted) return;
    lifecycle.browserClosed = stopped;
    if (stopped || control.read().paused) return;
    attempted = true;
    deps.onChange();
    if (!task.signal.aborted) success = await deps.check(task.signal);
  } catch {
    if (!task.signal.aborted && !lifecycle.browserClosed) {
      const stopped = await deps.isBrowserClosedByPerson().catch(() => false);
      if (stopped) {
        lifecycle.browserClosed = true;
        return;
      }
    }
    // Surface a failed attempt without persisting mail or provider errors.
    attempted = true;
  } finally {
    finishScheduledCheck(context, {
      attempted,
      task,
      beforeNextCheckAt,
      success,
    });
    lifecycle.current = undefined;
    if (!lifecycle.closed) {
      refreshBoardActivity();
      if (!lifecycle.browserClosed) wake();
      deps.onChange();
    }
  }
}

function finishScheduledCheck(
  { deps, schedule, lifecycle }: ReplyCheckSchedulerContext,
  {
    attempted,
    task,
    beforeNextCheckAt,
    success,
  }: {
    attempted: boolean;
    task: AbortController;
    beforeNextCheckAt: number | null;
    success: boolean;
  },
) {
  if (
    !lifecycle.closed &&
    attempted &&
    !task.signal.aborted &&
    !lifecycle.browserClosed
  ) {
    const at = Date.now();
    const savedNext =
      deps.source === "board" ? schedule.read().nextCheckAt : null;
    const next =
      deps.source === "board" &&
      savedNext !== null &&
      savedNext > at &&
      savedNext !== beforeNextCheckAt
        ? savedNext
        : at + REPLY_CHECK_INTERVAL_MS;
    schedule.finish(at, next, success);
  }
}
