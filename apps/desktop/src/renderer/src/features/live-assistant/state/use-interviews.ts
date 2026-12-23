import type { LiveInterviewEntry } from "@nestor/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  countInMonth,
  dayKey,
  isOpen,
  scheduleFor,
  type RoundEntry,
} from "../schedule/schedule";

export type Interviews = ReturnType<typeof useInterviews>;

export function useInterviews(historyVersion: number) {
  const [local, setLocal] = useState<RoundEntry[]>([]);
  const [entries, setEntries] = useState<LiveInterviewEntry[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [day, setDay] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  const [today, setToday] = useState(() => dayKey(new Date()));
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
  useEffect(() => {
    const next = new Date(today);
    next.setDate(next.getDate() + 1);
    const reset = () => setToday(dayKey(new Date()));
    const timer = setTimeout(reset, Math.max(0, next.getTime() - Date.now()));
    window.addEventListener("focus", reset);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", reset);
    };
  }, [today]);
  return useMemo(
    () => ({
      /** Rounds still to be held. */
      entries: entries.filter(isOpen),
      thisMonth: countInMonth(entries, today),
      day,
      setDay,
      local,
      setLocal,
      status,
      query,
      setQuery,
      refresh,
      ...scheduleFor([...entries, ...local], query, today),
    }),
    [entries, status, query, refresh, today, local, day],
  );
}
