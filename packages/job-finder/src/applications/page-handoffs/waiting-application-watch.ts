import type { ApplicationRow } from "@nestor/contracts";
import type { ApplicationStore } from "@nestor/db/applications";
import type { createLifecycleState } from "../queue/application-workers";

type CreateWaitingApplicationWatchInput = {
  waiting: Map<number, number>;
  applications: ApplicationStore;
  closePage: (id: number, attempt: number) => Promise<void>;
  watchPlan: Map<number, { next: number; closeUntil: number }>;
  recordPersonPress: (row: ApplicationRow, attempt: number) => Promise<boolean>;
  checkUploadRepair: (
    row: ApplicationRow,
    readUnheld?: boolean,
  ) => Promise<boolean>;
  lifecycleState: ReturnType<typeof createLifecycleState>;
};

export function createWaitingApplicationWatch({
  waiting,
  applications,
  closePage,
  watchPlan,
  recordPersonPress,
  checkUploadRepair,
  lifecycleState,
}: CreateWaitingApplicationWatchInput) {
  /**
   * How often a page waiting on the person is read. A read pulls the whole form
   * across the browser connection; every waiting page every two seconds kept the
   * main process busy with ten waiting, and the app lagged. A page the person
   * just opened or checked is read every two seconds for two minutes.
   */
  const WATCH_IDLE_MS = 30_000;

  const WATCH_CLOSE_MS = 2_000;

  let watching = false;

  async function watch(): Promise<void> {
    if (lifecycleState.stopped || watching) return;
    watching = true;
    try {
      for (const [id, attempt] of waiting) {
        const row = applications.getApplication(id);
        if (
          !row ||
          ["stopped", "skipped", "failed", "submitted", "uncertain"].includes(
            row.state,
          )
        ) {
          await closePage(id, attempt);
          continue;
        }
        if (
          row.attempt !== attempt ||
          !["ready", "needs_you"].includes(row.state)
        ) {
          waiting.delete(id);
          continue;
        }
        // Check for a personal send every cycle. Only an outstanding upload
        // repair needs the page's controls, and unheld pages are read when due.
        const now = Date.now();
        const plan = watchPlan.get(id);
        const due = !plan || now >= plan.next;
        if (due)
          watchPlan.set(id, {
            next:
              now +
              (plan && now < plan.closeUntil ? WATCH_CLOSE_MS : WATCH_IDLE_MS),
            closeUntil: plan?.closeUntil ?? 0,
          });
        if (await recordPersonPress(row, attempt)) continue;
        if (await checkUploadRepair(row, due)) continue;
      }
      for (const id of watchPlan.keys())
        if (!waiting.has(id)) watchPlan.delete(id);
    } finally {
      watching = false;
    }
  }
  return { watch };
}
