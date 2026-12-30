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
  if (deps.source === "board") {
    // Reconcile any stale in-progress board row left behind by a prior crash
    // without launching the browser.
    schedule.reconcileInterruptedBoards(Date.now(), REPLY_CHECK_INTERVAL_MS);
    schedule.advanceAfterBoardActivity(Date.now());
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: AbortController | undefined;
  let closed = false;
  let suspended = false;
  let browserClosed = false;
  let boardActivity = false;
  let boardActivityTimer: ReturnType<typeof setTimeout> | undefined;

  function refreshBoardActivity() {
    clearTimeout(boardActivityTimer);
    boardActivityTimer = undefined;
    if (closed || current || !boardActivity) return;
    boardActivity = false;
    if (schedule.advanceAfterBoardActivity(Date.now())) {
      if (!browserClosed) wake();
      deps.onChange();
    }
  }

  // Delivery and site changes can arrive in one transaction. Read its
  // committed state once, after any in-flight sweep has saved its timing.
  // Site-only sweeps during a 100+ source search coalesce over 250ms so
  // boardCheckTargets does not rescan on every individual source write.
  const unsubscribeBoards =
    deps.source === "board"
      ? deps.store.onChange((change) => {
          if (change.cause !== "sites" && !change.deliveryChanged) return;
          if (change.deliveryChanged) {
            clearTimeout(boardActivityTimer);
            boardActivityTimer = undefined;
            if (!boardActivity) {
              boardActivity = true;
              queueMicrotask(refreshBoardActivity);
            }
            return;
          }
          if (boardActivity) return;
          boardActivity = true;
          boardActivityTimer = setTimeout(refreshBoardActivity, 250);
        })
      : undefined;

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
    const beforeNextCheckAt = nextCheckAt;
    try {
      const stopped = await deps.isBrowserClosedByPerson();
      if (task.signal.aborted) return;
      browserClosed = stopped;
      if (stopped || control.read().paused) return;
      attempted = true;
      deps.onChange();
      if (!task.signal.aborted) success = await deps.check(task.signal);
    } catch {
      if (!task.signal.aborted && !browserClosed) {
        const stopped = await deps.isBrowserClosedByPerson().catch(() => false);
        if (stopped) {
          browserClosed = true;
          return;
        }
      }
      // Surface a failed attempt without persisting mail or provider errors.
      attempted = true;
    } finally {
      if (!closed && attempted && !task.signal.aborted && !browserClosed) {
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
      current = undefined;
      if (!closed) {
        refreshBoardActivity();
        if (!browserClosed) wake();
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
    notifyBrowserClosed() {
      if (closed) return;
      browserClosed = true;
      clearTimeout(timer);
      current?.abort();
      deps.onChange();
    },
    notifyBrowserReopened() {
      if (closed) return;
      // A check that is still unwinding after abort owns the timer until
      // its finally block. It must see this reopen even if wake returns.
      browserClosed = false;
      wake();
      deps.onChange();
    },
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
      unsubscribeBoards?.();
      unsubscribe();
      clearTimeout(boardActivityTimer);
      clearTimeout(timer);
      current?.abort();
    },
  };
}
