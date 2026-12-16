import { useEffect, useRef, useState } from "react";

/** Coalesce typing, serialize writes, and flush the latest edit when leaving. */
export function useProfileAutosave<T>(input: {
  value: T | null;
  blocked: boolean;
  /** Whether unmounting should still flush a pending edit (default true). */
  flushOnUnmount?: boolean;
  preserve?: ((value: T) => Promise<void>) | undefined;
  save: (value: T) => Promise<boolean | void> | void;
}) {
  const latest = useRef(input),
    mounted = useRef(true),
    cancelled = useRef(false),
    pending = useRef(false),
    attempted = useRef<string | null>(null),
    succeeded = useRef<string | null>(null),
    inFlight = useRef<Promise<void> | null>(null);
  latest.current = input;
  const [completed, setCompleted] = useState(0),
    [error, setError] = useState<string | null>(null);
  const key = input.value === null ? null : JSON.stringify(input.value);
  const flush = useRef<() => void>(() => {});
  flush.current = () => {
    if (cancelled.current) return;
    const current = latest.current;
    if (
      current.value === null ||
      JSON.stringify(current.value) === succeeded.current
    )
      return;
    void current.preserve?.(current.value).catch((reason: unknown) => {
      if (mounted.current)
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not keep your unsaved changes.",
        );
    });
    // Leaving the screen still saves ordinary edits unless the caller held
    // unmount saves back (e.g. an unresolved background conflict).
    const allowSave = mounted.current
      ? !current.blocked
      : current.flushOnUnmount !== false;
    if (pending.current || !allowSave) return;
    const fingerprint = JSON.stringify(current.value);
    if (fingerprint === attempted.current) return;
    attempted.current = fingerprint;
    pending.current = true;
    if (mounted.current) setError(null);
    inFlight.current = Promise.resolve()
      .then(() => current.save(current.value!))
      .then((ok) => {
        if (ok !== false) succeeded.current = fingerprint;
        if (ok === false && mounted.current)
          setError("Your latest changes could not be saved.");
      })
      .catch((reason: unknown) => {
        if (mounted.current)
          setError(
            reason instanceof Error
              ? reason.message
              : "Your latest changes could not be saved.",
          );
      })
      .finally(() => {
        pending.current = false;
        inFlight.current = null;
        if (mounted.current) setCompleted((version) => version + 1);
        else if (!cancelled.current) flush.current();
      });
  };
  useEffect(() => {
    cancelled.current = false;
    if (input.value === null) return;
    void input.preserve?.(input.value).catch((reason: unknown) => {
      if (mounted.current)
        setError(
          reason instanceof Error
            ? reason.message
            : "Could not keep your unsaved changes.",
        );
    });
  }, [key]);
  useEffect(() => {
    if (key === null || input.blocked) return;
    const timer = setTimeout(() => flush.current(), 350);
    return () => clearTimeout(timer);
  }, [key, input.blocked, completed]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      flush.current();
    };
  }, []);
  return {
    error,
    /** Suppresses any queued or unmount save (used when discarding edits). */
    cancel: () => {
      cancelled.current = true;
    },
    retry: () => {
      cancelled.current = false;
      attempted.current = null;
      flush.current();
    },
    /**
     * Saves the latest edit now, even one that failed before, and resolves
     * true once it is saved. False when it could not be saved, or while a
     * hold (a conflict, an import) keeps writes back.
     */
    saveNow: async (): Promise<boolean> => {
      const writesSettled = async () => {
        for (
          let running = inFlight.current;
          running;
          running = inFlight.current
        )
          await running;
      };
      // A write under way finishes first; the latest edit may be newer.
      await writesSettled();
      const value = latest.current.value;
      if (value === null) return true;
      const fingerprint = JSON.stringify(value);
      if (fingerprint === succeeded.current) return true;
      if (latest.current.blocked) return false;
      attempted.current = null;
      flush.current();
      await writesSettled();
      return succeeded.current === fingerprint;
    },
  };
}
