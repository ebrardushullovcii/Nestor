import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * How long a store read may run before the palette says it is searching.
 * A read normally lands well inside this, so the status line does not flash
 * "Searching" between two counts on every keystroke.
 */
const JOB_FINDER_GLOBAL_SEARCH_SLOW_MS = 200;

export function useSearchStatus({
  searching,
  isQueryLongEnough,
  incomplete,
  limited,
  resultCount,
}: {
  searching: boolean;
  isQueryLongEnough: boolean;
  incomplete: boolean | undefined;
  limited: boolean;
  resultCount: number;
}) {
  // "Searching" only once a read is actually slow. Until then the status
  // line keeps its last settled words, so it never flashes between counts.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!searching) {
      setSlow(false);
      return undefined;
    }
    const timer = setTimeout(
      () => setSlow(true),
      JOB_FINDER_GLOBAL_SEARCH_SLOW_MS,
    );
    return () => clearTimeout(timer);
  }, [searching]);
  const settledStatus =
    incomplete && resultCount === 0
      ? null
      : limited
        ? `Showing ${resultCount} ${resultCount === 1 ? "match" : "matches"} · keep typing to narrow`
        : `${resultCount} ${resultCount === 1 ? "result" : "results"}`;
  const lastSettledStatus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!isQueryLongEnough) lastSettledStatus.current = null;
    else if (!searching) lastSettledStatus.current = settledStatus;
  }, [isQueryLongEnough, searching, settledStatus]);
  const status = !searching
    ? settledStatus
    : slow
      ? "Searching your saved jobs…"
      : lastSettledStatus.current;
  return status;
}
