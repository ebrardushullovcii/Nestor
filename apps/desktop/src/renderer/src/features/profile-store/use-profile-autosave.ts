import { useEffect, useRef, useState } from "react";

/** Coalesce typing, serialize writes, and flush the latest edit when leaving. */
export function useProfileAutosave<T>(input: {
  value: T | null;
  blocked: boolean;
  preserve?: ((value: T) => Promise<void>) | undefined;
  save: (value: T) => Promise<boolean | void> | void;
}) {
  const latest = useRef(input),
    mounted = useRef(true),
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
    // Leaving the screen still saves: a hold only defers writes while the
    // person stays here, and the save's revision checks guard any overlap.
    if (pending.current || (current.blocked && mounted.current)) return;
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
        else flush.current();
      });
  };
  useEffect(() => {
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
    retry: () => {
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
