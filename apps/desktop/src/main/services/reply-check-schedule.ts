import type { JobStore } from "@nestor/db/job-store";
import { createReplyCheckScheduler } from "@nestor/job-finder/tracker-commands";
import { powerMonitor } from "electron";

import type { EmbeddedBrowser } from "./browser/embedded-browser";

export function startReplyCheckSchedule(
  store: JobStore,
  check: (signal: AbortSignal) => Promise<boolean>,
  browser?: EmbeddedBrowser,
  source: "mailbox" | "board" = "mailbox",
) {
  const schedule = createReplyCheckScheduler({
    store,
    source,
    check,
    isBrowserClosedByPerson: () => Promise.resolve(browser?.isClosedByPerson() ?? false),
    onChange: () => {
      store.notify({
        cause: "tracker",
        stages: ["applied"],
        ids: null,
        searchId: null,
      });
    },
  });
  const onSuspend = () => schedule.suspend();
  const onResume = () => schedule.resume();
  powerMonitor.on("suspend", onSuspend);
  powerMonitor.on("resume", onResume);
  powerMonitor.on("unlock-screen", onResume);
  let wasClosed = browser?.isClosedByPerson() ?? false;
  const unsubscribe = browser?.onStateChanged(() => {
    const closed = browser.isClosedByPerson();
    if (wasClosed === closed) return;
    wasClosed = closed;
    if (closed) schedule.notifyBrowserClosed();
    else schedule.notifyBrowserReopened();
  });
  schedule.wake();
  return {
    ...schedule,
    shutdown() {
      powerMonitor.off("suspend", onSuspend);
      powerMonitor.off("resume", onResume);
      powerMonitor.off("unlock-screen", onResume);
      unsubscribe?.();
      schedule.shutdown();
    },
  };
}
