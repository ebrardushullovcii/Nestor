import {
  createActivityControlStore,
  createReplyScheduleStore,
} from "@nestor/db/job-store";
import type { ReplyCheckSchedule } from "@nestor/contracts";
import {
  runScheduledReplyCheck,
  REPLY_CHECK_INTERVAL_MS,
  type ReplyCheckSchedulerDeps,
  type ReplyCheckSchedulerState,
} from "./run-scheduled-reply-check";
export { REPLY_CHECK_INTERVAL_MS } from "./run-scheduled-reply-check";

export function createReplyCheckScheduler(deps: ReplyCheckSchedulerDeps) {
  const schedule = createReplyScheduleStore(deps.store, deps.source);
  const control = createActivityControlStore(deps.store);
  if (deps.source === "board") {
    // Reconcile any stale in-progress board row left behind by a prior crash
    // without launching the browser.
    schedule.reconcileInterruptedBoards(Date.now(), REPLY_CHECK_INTERVAL_MS);
    schedule.advanceAfterBoardActivity(Date.now());
  }
  const lifecycle: ReplyCheckSchedulerState = {
    timer: undefined,
    current: undefined,
    closed: false,
    suspended: false,
    browserClosed: false,
    boardActivity: false,
    boardActivityTimer: undefined,
  };

  const { unsubscribeBoards, refreshBoardActivity } =
    watchScheduledBoardActivity({ deps, schedule, lifecycle }, wake);

  function state(): ReplyCheckSchedule {
    const saved = schedule.read();
    return {
      ...saved,
      checking: Boolean(lifecycle.current && !lifecycle.current.signal.aborted),
      paused: control.read().paused,
      browserClosed: lifecycle.browserClosed,
    };
  }

  function wake() {
    clearTimeout(lifecycle.timer);
    if (lifecycle.closed || lifecycle.suspended || lifecycle.current) return;
    const { enabled, nextCheckAt, paused } = state();
    if (!enabled || paused) return;
    const delay = Math.max(0, (nextCheckAt ?? 0) - Date.now());
    // A backwards system clock change must not overflow setTimeout.
    lifecycle.timer = setTimeout(
      () =>
        void runScheduledReplyCheck(
          { deps, schedule, control, lifecycle },
          { state, wake, refreshBoardActivity },
        ),
      Math.min(delay, REPLY_CHECK_INTERVAL_MS),
    );
    lifecycle.timer.unref?.();
  }

  const unsubscribe = control.onChange(() => {
    const { paused, pauseBehavior } = control.read();
    if (paused && pauseBehavior !== "finish_current")
      lifecycle.current?.abort();
    wake();
    if (schedule.read().enabled) deps.onChange();
  });
  return {
    state,
    setEnabled(enabled: boolean) {
      if (lifecycle.closed) return;
      schedule.setEnabled(enabled, Date.now());
      if (!enabled) {
        lifecycle.current?.abort();
        lifecycle.browserClosed = false;
      }
      wake();
      deps.onChange();
    },
    wake,
    notifyBrowserClosed() {
      if (lifecycle.closed) return;
      lifecycle.browserClosed = true;
      clearTimeout(lifecycle.timer);
      lifecycle.current?.abort();
      deps.onChange();
    },
    notifyBrowserReopened() {
      if (lifecycle.closed) return;
      // A check that is still unwinding after abort owns the timer until
      // its finally block. It must see this reopen even if wake returns.
      lifecycle.browserClosed = false;
      wake();
      deps.onChange();
    },
    suspend() {
      lifecycle.suspended = true;
      clearTimeout(lifecycle.timer);
      lifecycle.current?.abort();
    },
    resume() {
      lifecycle.suspended = false;
      wake();
    },
    shutdown() {
      lifecycle.closed = true;
      unsubscribeBoards?.();
      unsubscribe();
      clearTimeout(lifecycle.boardActivityTimer);
      clearTimeout(lifecycle.timer);
      lifecycle.current?.abort();
    },
  };
}

function watchScheduledBoardActivity(
  {
    deps,
    schedule,
    lifecycle,
  }: {
    deps: ReplyCheckSchedulerDeps;
    schedule: ReturnType<typeof createReplyScheduleStore>;
    lifecycle: ReplyCheckSchedulerState;
  },
  wake: () => void,
) {
  function refreshBoardActivity() {
    clearTimeout(lifecycle.boardActivityTimer);
    lifecycle.boardActivityTimer = undefined;
    if (lifecycle.closed || lifecycle.current || !lifecycle.boardActivity)
      return;
    lifecycle.boardActivity = false;
    if (schedule.advanceAfterBoardActivity(Date.now())) {
      if (!lifecycle.browserClosed) wake();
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
            clearTimeout(lifecycle.boardActivityTimer);
            lifecycle.boardActivityTimer = undefined;
            if (!lifecycle.boardActivity) {
              lifecycle.boardActivity = true;
              queueMicrotask(refreshBoardActivity);
            }
            return;
          }
          if (lifecycle.boardActivity) return;
          lifecycle.boardActivity = true;
          lifecycle.boardActivityTimer = setTimeout(refreshBoardActivity, 250);
        })
      : undefined;

  return { unsubscribeBoards, refreshBoardActivity };
}
