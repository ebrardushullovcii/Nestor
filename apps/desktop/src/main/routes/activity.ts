import { aiAccessStatus } from "@nestor/ai-providers/access-state";
import {
  ACTIVITY_CHANGED_CHANNEL,
  ACTIVITY_FEED_CHANNEL,
} from "@nestor/contracts";
import { createActivityStore } from "@nestor/db/job-store";
import type { IpcMain } from "electron";

import {
  broadcastToJobSubscribers,
  getCurrentJobSearchStatus,
} from "../services/job-commands";
import { getJobStore } from "../services/job-store";

/** The header and the assistant read the same live state. Account changes
 * already trigger a feed refresh through the ai_account job change. */
export function readActivityFeed(
  activity = createActivityStore(getJobStore()),
) {
  return activity.feed(Date.now(), {
    aiAccessPaused: aiAccessStatus() === "blocked",
    pausedSearchId: () => {
      const { search, parked } = getCurrentJobSearchStatus();
      return parked && !parked.requestRejected ? search?.id : undefined;
    },
  });
}

export function registerActivityRoutes(ipcMain: IpcMain): void {
  let observed: ReturnType<typeof createActivityStore> | undefined;
  let unsubscribe: (() => void) | undefined;
  ipcMain.handle(ACTIVITY_FEED_CHANNEL, () => {
    const activity = createActivityStore(getJobStore());
    if (activity !== observed) {
      unsubscribe?.();
      observed = activity;
      unsubscribe = activity.onChange(() =>
        broadcastToJobSubscribers(ACTIVITY_CHANGED_CHANNEL, null),
      );
    }
    return readActivityFeed(activity);
  });
}
