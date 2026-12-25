import type { JobDetail } from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";

import { getCleanedDescription } from "@renderer/lib/job-description";
import { readErrorText } from "./list-read-error";

const DETAIL_CACHE_MAX = 32;

interface DetailCacheBucket {
  entries: Map<number, JobDetail>;
  inFlight: Map<number, Promise<JobDetail | null>>;
  generation: number;
  subscribed: boolean;
}

// Scoped to the active `window.nestor.jobs` bridge so unit tests that replace
// `window.nestor.jobs` never leak cached entries into another test.
const detailCaches = new WeakMap<object, DetailCacheBucket>();

function getDetailCache(): DetailCacheBucket | null {
  const jobs = window.nestor?.jobs;
  if (!jobs) return null;
  let bucket = detailCaches.get(jobs);
  if (!bucket) {
    bucket = {
      entries: new Map(),
      inFlight: new Map(),
      generation: 0,
      subscribed: false,
    };
    detailCaches.set(jobs, bucket);
  }
  if (!bucket.subscribed && typeof jobs.onChange === "function") {
    bucket.subscribed = true;
    const target = bucket;
    try {
      jobs.onChange((change) => {
        if (change.cause === "application_progress") return;
        target.generation += 1;
        if (change.ids === null) {
          target.entries.clear();
          target.inFlight.clear();
        } else {
          for (const changedId of change.ids) {
            target.entries.delete(changedId);
            target.inFlight.delete(changedId);
          }
        }
      });
    } catch {
      target.subscribed = false;
    }
  }
  return bucket;
}

function readCachedDetail(id: number | null): JobDetail | null {
  if (id === null) return null;
  const bucket = getDetailCache();
  const cached = bucket?.entries.get(id);
  if (!cached || !bucket) return null;
  // Refresh LRU recency.
  bucket.entries.delete(id);
  bucket.entries.set(id, cached);
  return cached;
}

function writeCachedDetail(bucket: DetailCacheBucket, detail: JobDetail): void {
  // Pre-clean paragraphs while prefetching off the keydown paint frame so
  // frame-0 cache hits in JobDetailPane skip regex splitting synchronously.
  if (
    typeof detail.description === "string" &&
    typeof detail.title === "string" &&
    typeof detail.company === "string" &&
    typeof detail.location === "string"
  ) {
    getCleanedDescription(detail);
  }
  bucket.entries.delete(detail.id);
  bucket.entries.set(detail.id, detail);
  if (bucket.entries.size > DETAIL_CACHE_MAX) {
    const oldest = bucket.entries.keys().next().value;
    if (oldest !== undefined) bucket.entries.delete(oldest);
  }
}

export function fetchJobDetail(
  id: number,
  options?: { bypassCache?: boolean },
): Promise<JobDetail | null> {
  const bucket = getDetailCache();
  if (!bucket) return window.nestor.jobs.run("get_job", { id });
  if (!options?.bypassCache) {
    const cached = bucket.entries.get(id);
    if (cached) return Promise.resolve(cached);
    const pending = bucket.inFlight.get(id);
    if (pending) return pending;
  }
  const gen = bucket.generation;
  const promise = window.nestor.jobs
    .run("get_job", { id })
    .then((next) => {
      if (bucket.inFlight.get(id) === promise) bucket.inFlight.delete(id);
      if (next && bucket.generation === gen) writeCachedDetail(bucket, next);
      return next;
    })
    .catch((error) => {
      if (bucket.inFlight.get(id) === promise) bucket.inFlight.delete(id);
      throw error;
    });
  bucket.inFlight.set(id, promise);
  return promise;
}

/**
 * Warms the bounded LRU detail cache for nearby rows (e.g. next/previous in
 * Find jobs) so keyboard triage (`j`/`k`) paints the detail pane on frame 0.
 * Invalidated live by `jobs:changed`.
 */
export function prefetchJobDetails(
  ids: readonly (number | null | undefined)[],
): void {
  const bucket = getDetailCache();
  if (!bucket) return;
  for (const id of ids) {
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) continue;
    if (bucket.entries.has(id) || bucket.inFlight.has(id)) continue;
    void fetchJobDetail(id).catch(() => undefined);
  }
}

/**
 * One job in full from `get_job`, refetched when a change names it. A failed
 * read is kept as `error` (the last job drawn stays) until `retry` or the
 * next change reads it again.
 */
export function useJobDetail(id: number | null): {
  job: JobDetail | null;
  error: string | null;
  retry: () => void;
} {
  const cachedNow = readCachedDetail(id);
  const [job, setJob] = useState<JobDetail | null>(() => cachedNow);
  const [failure, setFailure] = useState<{ id: number; error: string } | null>(
    null,
  );
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const latestId = useRef(id);
  latestId.current = id;
  // Keeps the last cache-hit detail for the active `id` stable even if the
  // bounded 32-entry LRU later evicts it, so cache hits never trigger a
  // redundant second React render via `setJob(cached)` inside the effect.
  const resolvedRef = useRef<JobDetail | null>(cachedNow);
  if (id === null) resolvedRef.current = null;
  else if (job?.id === id) resolvedRef.current = job;
  else if (cachedNow?.id === id) resolvedRef.current = cachedNow;
  const loadedState = useRef<{ id: number | null; attempt: number }>({
    id: null,
    attempt: -1,
  });
  const dirtyWhileHidden = useRef(false);
  const onShownChange = useRef<(() => void) | null>(null);

  useEffect(() => {
    return window.nestor.jobs.onChange((change) => {
      if (change.cause === "application_progress") return;
      const activeId = latestId.current;
      if (
        activeId !== null &&
        (change.ids === null || change.ids.includes(activeId))
      ) {
        if (onShownChange.current) onShownChange.current();
        else dirtyWhileHidden.current = true;
      }
    });
  }, []);

  useEffectWhileKeptRouteShown(() => {
    if (id === null) {
      loadedState.current = { id: null, attempt };
      dirtyWhileHidden.current = false;
      onShownChange.current = null;
      resolvedRef.current = null;
      setJob((previous) => (previous === null ? previous : null));
      setFailure((previous) => (previous === null ? previous : null));
      return undefined;
    }
    let live = true;
    const load = (bypassCache: boolean) => {
      dirtyWhileHidden.current = false;
      return fetchJobDetail(id, { bypassCache })
        .then((next) => {
          if (!live) return;
          loadedState.current = { id, attempt };
          resolvedRef.current = next;
          setJob(next);
          setFailure((previous) => (previous === null ? previous : null));
        })
        .catch((error: unknown) => {
          if (live)
            setFailure({
              id,
              error:
                error instanceof Error
                  ? readErrorText(error.message)
                  : "The job could not be read.",
            });
        });
    };
    onShownChange.current = () => {
      void load(true);
    };
    const isFresh =
      loadedState.current.id === id &&
      loadedState.current.attempt === attempt &&
      !dirtyWhileHidden.current;
    if (!isFresh) {
      const cached =
        attempt === 0 && !dirtyWhileHidden.current
          ? readCachedDetail(id)
          : null;
      if (cached) {
        loadedState.current = { id, attempt };
        dirtyWhileHidden.current = false;
        resolvedRef.current = cached;
        setFailure((previous) => (previous === null ? previous : null));
      } else {
        void load(attempt > 0 || dirtyWhileHidden.current);
      }
    }
    return () => {
      live = false;
      onShownChange.current = null;
    };
  }, [id, attempt]);
  const resolvedJob =
    id === null
      ? null
      : job?.id === id
        ? job
        : cachedNow?.id === id
          ? cachedNow
          : resolvedRef.current?.id === id
            ? resolvedRef.current
            : null;
  return {
    job: resolvedJob,
    error: failure?.id === id ? failure.error : null,
    retry,
  };
}
