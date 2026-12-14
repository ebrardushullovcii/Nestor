import type { ReplyCheckSchedule } from "@nestor/contracts";
import {
  createActivityControlStore,
  createReplyScheduleStore,
  type JobStore,
} from "@nestor/db/job-store";

// Count from completion, including after sleep. A week away means one check.
export const REPLY_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1_000;

export function createReplyCheckScheduler(deps: {
  store: JobStore;
  source?: "mailbox" | "board";
  isBrowserClosedByPerson: () => Promise<boolean>;
  check: (signal: AbortSignal) => Promise<boolean>;
  onChange: () => void;
}) {
  const schedule = createReplyScheduleStore(deps.store, deps.source);
  const control = createActivityControlStore(deps.store);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: AbortController | undefined;
  let closed = false;
  let suspended = false;
  let browserClosed = false;

  function state(): ReplyCheckSchedule {
    const saved = schedule.read();
    return {
      ...saved,
      checking: Boolean(current && !current.signal.aborted),
      paused: control.read().paused,
      browserClosed,
    };
  }

  function wake() {
    clearTimeout(timer);
    if (closed || suspended || current) return;
    const { enabled, nextCheckAt, paused } = state();
    if (!enabled || paused) return;
    const delay = Math.max(0, (nextCheckAt ?? 0) - Date.now());
    // A backwards system clock change must not overflow setTimeout.
    timer = setTimeout(
      () => void run(),
      Math.min(delay, REPLY_CHECK_INTERVAL_MS),
    );
    timer.unref?.();
  }

  async function run() {
    if (closed || suspended || current) return;
    const { enabled, paused, nextCheckAt } = state();
    if (!enabled || paused) return;
    if (nextCheckAt !== null && nextCheckAt > Date.now()) return wake();
    const task = new AbortController();
    current = task;
    browserClosed = false;
    let attempted = false;
    let success = false;
    try {
      const stopped = await deps.isBrowserClosedByPerson();
      if (task.signal.aborted) return;
      browserClosed = stopped;
      if (stopped || control.read().paused) return;
      attempted = true;
      deps.onChange();
      if (!task.signal.aborted) success = await deps.check(task.signal);
    } catch {
      // Surface a failed attempt without persisting mail or provider errors.
      attempted = true;
    } finally {
      current = undefined;
      if (!closed) {
        if (attempted && !task.signal.aborted) {
          const at = Date.now();
          schedule.finish(at, at + REPLY_CHECK_INTERVAL_MS, success);
        }
        if (!browserClosed || task.signal.aborted) wake();
        deps.onChange();
      }
    }
  }

  const unsubscribe = control.onChange(() => {
    const { paused, pauseBehavior } = control.read();
    if (paused && pauseBehavior !== "finish_current") current?.abort();
    wake();
    if (schedule.read().enabled) deps.onChange();
  });
  return {
    state,
    setEnabled(enabled: boolean) {
      if (closed) return;
      schedule.setEnabled(enabled, Date.now());
      if (!enabled) {
        current?.abort();
        browserClosed = false;
      }
      wake();
      deps.onChange();
    },
    wake,
    suspend() {
      suspended = true;
      clearTimeout(timer);
      current?.abort();
    },
    resume() {
      suspended = false;
      wake();
    },
    shutdown() {
      closed = true;
      unsubscribe();
      clearTimeout(timer);
      current?.abort();
    },
  };
}
