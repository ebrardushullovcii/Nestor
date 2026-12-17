import { renameLines } from "../state/apply-live-event";
import {
  LIVE_HISTORY_LIMITS,
  type LiveJobLink,
  type LiveSession,
  type LiveSessionRecord,
  type LiveReviewPage,
} from "@nestor/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

const pageSize = LIVE_HISTORY_LIMITS.sessions;

export function useHistory(
  { job, historyVersion }: { job: LiveJobLink | null; historyVersion: number },
  filter: string,
) {
  const [loadedFilter, setLoadedFilter] = useState(filter);
  const [sessions, setSessions] = useState<readonly LiveSession[] | null>(null);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const previous = useRef({ filter, job, count: 0 });
  const load = useCallback(
    async (older: boolean) => {
      const token = ++generation.current;
      const prior = previous.current;
      const target =
        !older && prior.filter === filter && prior.job === job
          ? prior.count
          : 0;
      const offset = older ? prior.count : 0;
      setBusy(true);
      setFailed(false);
      try {
        const rows: LiveSession[] = [];
        let remaining = false;
        do {
          const page = await window.nestor.liveAssistant.listSessions({
            job,
            filter,
            offset: offset + rows.length,
          });
          if (token !== generation.current) return;
          rows.push(...page.slice(0, pageSize));
          remaining = page.length > pageSize;
        } while (remaining && rows.length < target);
        previous.current = { filter, job, count: offset + rows.length };
        setSessions((current) =>
          older ? [...(current ?? []), ...rows] : rows,
        );
        setLoadedFilter(filter);
        setMore(remaining);
      } catch {
        if (token === generation.current) setFailed(true);
      } finally {
        if (token === generation.current) setBusy(false);
      }
    },
    [filter, job],
  );
  useEffect(() => {
    const timer = setTimeout(() => void load(false), filter ? 150 : 0);
    return () => {
      clearTimeout(timer);
      generation.current++;
    };
  }, [load, historyVersion, filter]);
  return {
    sessions,
    more,
    disableMore: busy || loadedFilter !== filter,
    failed,
    load,
    stale: loadedFilter !== filter,
  };
}

export function useReview(sessionId: string, version: number) {
  const [record, setRecord] = useState<LiveSessionRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const load = useCallback(
    async (page: LiveReviewPage) => {
      const token = ++generation.current;
      setBusy(true);
      setError(null);
      try {
        const next = await window.nestor.liveAssistant.getSession(
          sessionId,
          page,
        );
        if (token !== generation.current) return;
        if (!next) {
          setError("This call is no longer available.");
          return;
        }
        setRecord((current) => {
          if (!current) return next;
          if (page.only)
            return {
              ...next,
              lines: [...current.lines, ...next.lines],
              turns: [...current.turns, ...next.turns],
            };
          // A note, job link or summary update preserves already loaded history.
          return {
            ...next,
            lines: [...next.lines, ...current.lines.slice(next.lines.length)],
            turns: [...next.turns, ...current.turns.slice(next.turns.length)],
          };
        });
      } catch {
        if (token === generation.current)
          setError("Couldn’t load the call. Try again.");
      } finally {
        if (token === generation.current) setBusy(false);
      }
    },
    [sessionId],
  );
  useSpeakerEdits(sessionId, setRecord);
  const reload = useCallback(() => void load({ lines: 0, turns: 0 }), [load]);
  useEffect(() => {
    reload();
    return () => {
      generation.current++;
    };
  }, [reload, version]);
  function more(only: "lines" | "turns") {
    if (record && !busy)
      void load({
        lines: record.lines.length,
        turns: record.turns.length,
        only,
      });
  }
  return { record, error, setError, reload, more, busy };
}

function useSpeakerEdits(
  sessionId: string,
  setRecord: React.Dispatch<React.SetStateAction<LiveSessionRecord | null>>,
) {
  useEffect(
    () =>
      window.nestor.liveAssistant.onEvent((event) => {
        if (event.type !== "speaker-edit" || event.edit.sessionId !== sessionId)
          return;
        const { lineId, name } = event.edit;
        setRecord((old) =>
          old
            ? {
                ...old,
                lines: renameLines(old.lines, lineId, name),
              }
            : old,
        );
      }),
    [sessionId],
  );
}
