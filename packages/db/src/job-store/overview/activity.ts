import type { ActivityFeed } from "@nestor/contracts";
import { NESTOR_REQUEST_REJECTED_MESSAGE } from "@nestor/contracts";

import { createActivityControlStore } from "../shared/activity-control";

import type { JobStore } from "../shared/store";

import {
  LIMIT,
  readActivitySearches,
  countActivityWork,
  readActivityResumes,
  readActivityApplications,
  readActivityMoves,
} from "./activity-rows";

/** Finished work stays in Activity this long. */
const FINISHED_FOR_MS = 86_400_000;
const stores = new WeakMap<JobStore, ActivityStore>();

export function createActivityStore(store: JobStore): ActivityStore {
  let activity = stores.get(store);
  if (!activity) {
    activity = openActivityStore(store);
    stores.set(store, activity);
  }
  return activity;
}

/**
 * Activity's rows: searches, resume writing and Apply work that are running
 * or finished within the last day, each from an indexed state and time.
 * Applications waiting on the person are left to Needs you.
 */
function openActivityStore(store: JobStore) {
  const { sql } = store;
  const control = createActivityControlStore(store);
  const checks = new Map<number, Promise<unknown>>();
  const listeners = new Set<() => void>();
  function changed() {
    for (const listener of listeners) listener();
  }
  return {
    onChange(listener: () => void) {
      const notify = () => {
        try {
          listener();
        } catch {
          // Reporting cannot interrupt a check or a pause.
        }
      };
      listeners.add(notify);
      const unsubscribe = control.onChange(notify);
      return () => {
        unsubscribe();
        listeners.delete(notify);
      };
    },
    trackReceiptCheck(id: number, operation: Promise<unknown>) {
      checks.set(id, operation);
      const settled = () => {
        if (checks.get(id) !== operation) return;
        checks.delete(id);
        changed();
      };
      void operation.then(settled, settled);
      changed();
    },
    feed(
      now = Date.now(),
      live?: {
        aiAccessPaused: boolean;
        pausedSearchId(): string | undefined;
      },
    ): ActivityFeed {
      const since = now - FINISHED_FOR_MS;
      const searches = readActivitySearches(sql, since);
      const checkIds = JSON.stringify([...checks.keys()]);
      const activity = countActivityWork(sql, checkIds);
      const resumes = readActivityResumes(sql, since, activity.writing);
      const applications = readActivityApplications(store, {
        checkIds,
        since,
        applying: activity.applying,
      });
      const moves = readActivityMoves(sql, since);
      const liveSearches = searches.filter(
        (search) => search.state === "running",
      );
      // A search suspended for AI access keeps its running record. Its
      // live status is only needed when a search is present.
      const pausedId = liveSearches.length ? live?.pausedSearchId() : undefined;
      let runningSearches = 0;
      let parkedSearch = false;
      for (const search of liveSearches) {
        if (search.error === NESTOR_REQUEST_REJECTED_MESSAGE)
          parkedSearch = true;
        else if (search.id === pausedId) search.aiAccessPaused = true;
        else runningSearches++;
      }
      return {
        searches,
        resumes,
        applications,
        moves,
        running: runningSearches + activity.writing + activity.applying,
        ...(activity.checking ? { offlineHeld: activity.checking } : {}),
        ...(activity.queued_applications > LIMIT
          ? { moreQueuedApplications: activity.queued_applications - LIMIT }
          : {}),
        ...(activity.queued_resumes > LIMIT
          ? { moreQueuedResumes: activity.queued_resumes - LIMIT }
          : {}),
        ...(live?.aiAccessPaused ? { aiAccessPaused: true } : {}),
        ...(control.read().paused ? { applyPaused: true } : {}),
        ...(parkedSearch || activity.parked > 0
          ? { requestRejected: true }
          : {}),
      };
    },
  };
}

type ActivityStore = ReturnType<typeof openActivityStore>;
