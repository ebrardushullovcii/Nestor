import { useEffect, useSyncExternalStore } from "react";
import type { ActivityFeed } from "@nestor/contracts";

import { afterFirstScreen } from "../shared/after-first-screen";

/**
 * Activity's rows from the job store, read once the first screen is shown
 * and again after every store change or search progress update. One copy
 * per window, shared by the header button's count and the open panel.
 */
export interface ActivityFeedState {
  feed: ActivityFeed | null;
  /** The last read failed; `feed` is what the one before it returned. */
  failed: boolean;
}

let state: ActivityFeedState = { feed: null, failed: false };
let started = false;
/** Bumped when the last user unmounts: a read or tick from before is dropped. */
let generation = 0;
let users = 0;
/** Counts reads started: only the newest one's answer is shown. */
let reads = 0;
let pending: ReturnType<typeof setTimeout> | null = null;
/** When the last read started, to keep reads at most one a gap. */
let lastReadAt = Number.NEGATIVE_INFINITY;
let unsubscribes: Array<() => void> = [];
const listeners = new Set<() => void>();

function read(): void {
  // Hosts without the bridge (tests of other screens) have no Activity, and
  // a tick that outlived its window has nothing to read.
  if (typeof window === "undefined") return;
  const activity = window.nestor?.activity;
  if (!activity) return;
  const current = generation;
  const mine = ++reads;
  lastReadAt = Date.now();
  const settle = (next: ActivityFeedState) => {
    if (current !== generation || mine !== reads) return;
    state = next;
    for (const listener of listeners) listener();
  };
  void activity.feed().then(
    (feed) => settle({ feed, failed: false }),
    () => settle({ feed: state.feed, failed: true }),
  );
}

// A search changes the store several times a second; reading the feed after
// each burst kept main busy enough to hold screens back. Once a second is
// still live for the counts and progress it shows.
const REFRESH_GAP_MS = 1000;

/**
 * Reads again, at most once a gap: a change after a quiet second reads at
 * once (an application that just finished stops counting as running at
 * once), and the rest of a burst becomes one read when the gap ends.
 */
export function refreshActivityFeed(): void {
  if (!started || pending !== null) return;
  const wait = lastReadAt + REFRESH_GAP_MS - Date.now();
  if (wait <= 0) {
    read();
    return;
  }
  pending = setTimeout(() => {
    pending = null;
    read();
  }, wait);
}

/**
 * Reads now, for something the person did (opened Activity, pressed Try
 * again): a refresh still waiting out its gap is folded into this read.
 */
export function readActivityFeedNow(): void {
  if (!started) return;
  if (pending !== null) clearTimeout(pending);
  pending = null;
  read();
}

function start(): void {
  if (started || typeof window === "undefined" || !window.nestor?.activity)
    return;
  started = true;
  const current = generation;
  afterFirstScreen(() => {
    if (current !== generation) return;
    read();
    unsubscribes = [
      window.nestor.activity.onChange?.(refreshActivityFeed),
      window.nestor.jobs.onChange?.((change) => {
        if (change.deliveryChanged) readActivityFeedNow();
        else refreshActivityFeed();
      }),
      window.nestor.jobs.onSearchStatus?.(refreshActivityFeed),
    ].filter((unsubscribe): unsubscribe is () => void => !!unsubscribe);
  });
}

/** The last user went away: no timer, listener or read outlives it. */
function stop(): void {
  generation += 1;
  started = false;
  if (pending !== null) clearTimeout(pending);
  pending = null;
  for (const unsubscribe of unsubscribes.splice(0)) unsubscribe();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const snapshot = () => state;

/**
 * The header's count: everything the store counts as running, less the
 * applications Apply holds while the device is offline. It matches the rows
 * under "Running now"; waiting work is not counted.
 */
export function activityRunningCount(
  feed: ActivityFeed | null,
  offline = false,
): number {
  if (!feed) return 0;
  return Math.max(0, feed.running - (offline ? (feed.offlineHeld ?? 0) : 0));
}

export function useActivityFeed(): ActivityFeedState {
  useEffect(() => {
    users += 1;
    start();
    return () => {
      users -= 1;
      if (users === 0) stop();
    };
  }, []);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
