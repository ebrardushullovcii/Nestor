import { useCallback, useState } from "react";

function cleanKeepReadingError(reason: unknown): string {
  if (!(reason instanceof Error)) return "Could not keep reading. Try again.";
  return (
    reason.message.replace(
      /^Error invoking remote method '[^']+': (Error: )?/u,
      "",
    ) || "Could not keep reading. Try again."
  );
}

/**
 * Keep reading: a full read of one site, or of every site the last Quick
 * search stopped early. The search panel shows the run it starts.
 */
export function useKeepReading() {
  const [pendingTarget, setPendingTarget] = useState<number | "all" | null>(
      null,
    ),
    [error, setError] = useState<string | null>(null);
  const keepReading = useCallback((id?: number) => {
    setPendingTarget(id === undefined ? "all" : id);
    setError(null);
    void window.nestor.jobs
      .run("keep_reading", id === undefined ? {} : { id })
      .catch((reason: unknown) => setError(cleanKeepReadingError(reason)))
      .finally(() => setPendingTarget(null));
  }, []);
  const clearError = useCallback(() => setError(null), []);
  return {
    keepReading,
    clearError,
    pending: pendingTarget !== null,
    pendingTarget,
    error,
  };
}
