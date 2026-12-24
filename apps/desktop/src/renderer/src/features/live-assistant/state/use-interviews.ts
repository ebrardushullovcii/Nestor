import type { LiveInterviewEntry } from "@nestor/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  countInMonth,
  isOpen,
  scheduleFor,
  type RoundEntry,
} from "../schedule/schedule";

export type Interviews = ReturnType<typeof useInterviews>;

/** The time to the minute, and at once when they come back to the window. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = setInterval(tick, 60_000);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", tick);
    };
  }, []);
  return now;
}

export function useInterviews(historyVersion: number) {
  const [local, setLocal] = useState<RoundEntry[]>([]);
  const [entries, setEntries] = useState<LiveInterviewEntry[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [day, setDay] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const now = useNow();
  const version = useRef(0);
  const refresh = useCallback(() => {
    const request = ++version.current;
    void window.nestor.liveAssistant
      .listInterviews()
      .then((rows) => {
        if (version.current !== request) return;
        setEntries(rows);
        setStatus("ready");
      })
      .catch(() => {
        if (version.current === request) setStatus("error");
      });
  }, []);
  useEffect(() => {
    const unsubscribe = window.nestor.jobs.onChange(({ cause }) => {
      if (cause === "tracker" || cause === "application") refresh();
    });
    refresh();
    return () => {
      version.current++;
      unsubscribe();
    };
  }, [refresh, historyVersion]);
  return useMemo(
    () => ({
      /** Rounds still to be held. */
      entries: entries.filter(isOpen),
      thisMonth: countInMonth(entries, now),
      day,
      setDay,
      local,
      setLocal,
      status,
      query,
      setQuery,
      refresh,
      ...scheduleFor([...entries, ...local], query, now),
    }),
    [entries, status, query, refresh, now, local, day],
  );
}
