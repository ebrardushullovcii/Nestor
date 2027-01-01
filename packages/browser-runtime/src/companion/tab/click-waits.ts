import type { TabState } from "./tab-state";
import { checkTab, waitForQuiet } from "./commands";

/** Waits until one of these is woken, the time is over, or the work or the tab ends. */
function waitForWake(
  tab: TabState,
  waiters: Set<() => void>,
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted || tab.isDetached) {
      resolve();
      return;
    }
    const done = () => {
      clearTimeout(timer);
      waiters.delete(done);
      signal?.removeEventListener("abort", done);
      tab.detached.signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    waiters.add(done);
    signal?.addEventListener("abort", done, { once: true });
    tab.detached.signal.addEventListener("abort", done, { once: true });
  });
}

const isStillSince = (tab: TabState, sinceMs: number) =>
  !tab.mainFrameLoading && tab.lastActivityMs < sinceMs;

export async function waitIfActiveAfterClick(
  tab: TabState,
  sinceMs: number,
  signal?: AbortSignal,
) {
  checkTab(tab);
  // Avoid paying net.quiet's 500ms idle tail on local UI clicks (toggles,
  // dropdowns, dialogs) that trigger neither a navigation nor a network call.
  if (isStillSince(tab, sinceMs))
    await waitForWake(tab, tab.activityWaiters, 40, signal);
  if (isStillSince(tab, sinceMs)) return;
  await waitForPostClickSettle(tab, sinceMs, signal);
}

export async function waitForPostClickSettle(
  tab: TabState,
  sinceMs: number,
  signal?: AbortSignal,
) {
  checkTab(tab);
  // A form POST or navigation often queues asynchronously right after
  // mouseReleased; wait briefly for activity before treating the page as quiet.
  if (isStillSince(tab, sinceMs))
    await waitForWake(tab, tab.activityWaiters, 350, signal);
  if (tab.mainFrameLoading)
    await waitForWake(tab, tab.loadStopWaiters, 5_000, signal);
  await waitForQuiet(tab);
  if (tab.mainFrameLoading)
    await waitForWake(tab, tab.loadStopWaiters, 2_000, signal);
}
