import type { TrackedApplication } from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { useEffectWhileKeptRouteShown } from "@renderer/features/job-finder/lib/kept-route-visibility";
import { affectsTracker } from "./tracker-format";

/** One application in full, kept current as it or its history changes. */
export function useApplication(jobId: number | null) {
  const [application, setApplication] = useState<TrackedApplication | null>(
    null,
  );
  // The last read failed. With nothing shown the pane says so in place of
  // the details; over details already shown it is one line, and they stay.
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(jobId);
  latest.current = jobId;
  const dirtyWhileHidden = useRef(false);
  const onShownChange = useRef<(() => void) | null>(null);
  // Reads can finish out of order (a save, then Undo); only the newest counts.
  const readSeq = useRef(0);

  const load = useCallback(async () => {
    const id = latest.current;
    const seq = ++readSeq.current;
    dirtyWhileHidden.current = false;
    if (id === null) {
      setApplication(null);
      setError(null);
      return;
    }
    try {
      const next = await window.nestor.tracker.run("get_application", {
        jobId: id,
      });
      if (latest.current !== id || seq !== readSeq.current) return;
      setApplication(next);
      setError(null);
    } catch (failure) {
      if (latest.current === id && seq === readSeq.current)
        setError(describeError(failure));
    }
  }, []);

  useEffect(() => {
    setApplication(null);
    setError(null);
    void load();
  }, [jobId, load]);

  useEffect(
    () =>
      window.nestor.jobs.onChange((change) => {
        const id = latest.current;
        if (
          id !== null &&
          ((change.ids === null && Boolean(affectsTracker(change))) ||
            Boolean(change.ids?.includes(id)))
        ) {
          if (onShownChange.current) onShownChange.current();
          else dirtyWhileHidden.current = true;
        }
      }),
    [],
  );

  useEffectWhileKeptRouteShown(() => {
    onShownChange.current = () => void load();
    if (dirtyWhileHidden.current) void load();
    return () => {
      onShownChange.current = null;
    };
  }, [load]);

  return { application, error, reload: load };
}

export function describeError(error: unknown): string {
  const message =
    error instanceof Error
      ? error.message.replace(
          /^Error invoking remote method '[^']+': (\w*Error: )?/u,
          "",
        )
      : "";
  // A rejected input arrives as the validator's JSON, which says nothing to a person.
  return message && !message.startsWith("[")
    ? message
    : "Something went wrong.";
}
