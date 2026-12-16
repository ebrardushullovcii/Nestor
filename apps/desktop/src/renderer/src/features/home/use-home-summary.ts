import type { HomeSummary } from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";

/** Changes come in bursts while Apply works; read again at most this often. */
const REFRESH_GAP_MS = 500;

/**
 * Home's numbers, read again whenever the job store changes. While Home is
 * kept hidden behind another screen, changes only mark it dirty so zero IPC
 * runs off-screen; returning immediately refreshes if anything changed.
 */
export function useHomeSummary(): {
  summary: HomeSummary | null;
  error: string | null;
  /** Reads again after a failed read. */
  retry: () => void;
} {
  const [summary, setSummary] = useState<HomeSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const loadedRef = useRef(false);
  const errorRef = useRef<string | null>(null);
  const lastAttemptRef = useRef(-1);
  const lastRead = useRef(0);
  const dirtyWhileHiddenRef = useRef(false);
  const onShownChangeRef = useRef<(() => void) | null>(null);

  const retry = useCallback(() => {
    errorRef.current = null;
    setError(null);
    setAttempt((value) => value + 1);
  }, []);

  useEffect(() => {
    return window.nestor.jobs.onChange((change) => {
      if (change.cause === "application_progress") return;
      if (onShownChangeRef.current) {
        onShownChangeRef.current();
      } else {
        dirtyWhileHiddenRef.current = true;
      }
    });
  }, []);

  useEffectWhileKeptRouteShown(() => {
    let live = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const load = () => {
      timer = null;
      inFlight = true;
      window.nestor.home
        .summary({ utcOffsetMinutes: -new Date().getTimezoneOffset() })
        .then((next) => {
          inFlight = false;
          if (!live) return;
          loadedRef.current = true;
          lastRead.current = Date.now();
          errorRef.current = null;
          setSummary(next);
          setError(null);
        })
        .catch((reason: unknown) => {
          inFlight = false;
          if (live) {
            const message =
              reason instanceof Error ? reason.message : "Home could not load.";
            errorRef.current = message;
            setError(message);
          }
        });
    };
    onShownChangeRef.current = () => {
      timer ??= setTimeout(load, REFRESH_GAP_MS);
    };
    const needsLoad =
      !loadedRef.current ||
      Date.now() - lastRead.current >= 60_000 ||
      dirtyWhileHiddenRef.current ||
      errorRef.current !== null ||
      lastAttemptRef.current !== attempt;
    dirtyWhileHiddenRef.current = false;
    lastAttemptRef.current = attempt;
    if (needsLoad) load();
    // A reminder can come due without any store write. Refresh on the
    // clock while Home is shown, including after sleep or a day rollover.
    const clock = setInterval(() => {
      if (!inFlight && !timer) load();
    }, 60_000);
    return () => {
      clearInterval(clock);
      live = false;
      if (timer || inFlight) dirtyWhileHiddenRef.current = true;
      onShownChangeRef.current = null;
      if (timer) clearTimeout(timer);
    };
  }, [attempt]);

  return { summary, error, retry };
}
