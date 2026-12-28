import { renameLines } from "../state/rename-lines";
import {
  LIVE_HISTORY_PAGE,
  type LiveJobLink,
  type LiveSession,
  type LiveSessionRecord,
} from "@nestor/contracts";
import { reviewTurns } from "@nestor/live-assistant";
import { useCallback, useEffect, useRef, useState } from "react";

const pageSize = LIVE_HISTORY_PAGE;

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

/** One saved call with everything in it, read again after each change to it. */
export function useReview(sessionId: string, version: number) {
  const [record, setRecord] = useState<LiveSessionRecord | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const reload = useCallback(() => {
    const token = ++generation.current;
    const fail = (problem: string) => {
      if (token === generation.current) setError(problem);
    };
    setError(null);
    window.nestor.liveAssistant.getSession(sessionId).then(
      (next) => {
        if (!next) fail("This call is no longer available.");
        else if (token === generation.current)
          setRecord({ ...next, turns: reviewTurns(next.turns) });
      },
      () => fail("Couldn’t load the call. Try again."),
    );
  }, [sessionId]);
  useSpeakerEdits(sessionId, setRecord);
  useEffect(() => {
    reload();
    return () => {
      generation.current++;
    };
  }, [reload, version]);
  return { record, error, reload };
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
