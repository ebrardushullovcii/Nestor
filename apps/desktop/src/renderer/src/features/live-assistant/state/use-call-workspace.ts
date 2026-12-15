import type {
  LiveInterviewEntry,
  LiveJobLink,
  LiveSession,
} from "@nestor/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Draft } from "../session/call-details";
import { entryKey, resolveRound } from "../session/schedule";
import type { LiveTab } from "../shell/workspace-navigation";
import { useInterviews, type Interviews } from "./use-interviews";

export type CallWorkspace = ReturnType<typeof useCallWorkspace>;

function initialDraft(entry?: LiveInterviewEntry): Draft {
  return {
    title: entry?.round?.slice(0, 200) ?? "",
    context: "",
    job: entry?.job ?? null,
    interview: "general",
    resume: false,
  };
}

function landingTab(active: boolean, schedule: Interviews): LiveTab {
  if (active || (schedule.status === "ready" && !schedule.entries.length))
    return "call";
  return "interviews";
}

export function useCallWorkspace(session: LiveSession | null) {
  const schedule = useInterviews();
  const [page, setPage] = useState<LiveTab | null>(null);
  const [choice, choose] = useState<LiveInterviewEntry>();
  const key = choice ? entryKey(choice) : "";
  const [drafts, setDrafts] = useState<Record<string, Partial<Draft>>>({});
  const [historyJob, setHistoryJob] = useState<LiveJobLink | null>(null);
  const active = !!session;
  const entry = useMemo(
    () => resolveRound(choice, schedule.entries),
    [choice, schedule.entries],
  );
  const draft = { ...initialDraft(entry ?? choice), ...drafts[key] };
  useEffect(() => {
    if (!choice || !entry || choice.eventId === entry.eventId || active) return;
    // A job awaiting its first date has just acquired a tracker event.
    choose(entry);
    setDrafts((old) => {
      const next = { ...old, [entryKey(entry)]: old[key] ?? {} };
      delete next[key];
      return next;
    });
  }, [choice, entry, key, active]);
  const tab = page ?? landingTab(active, schedule);
  const select = useCallback((next: LiveTab) => {
    setHistoryJob(null);
    setPage(next);
  }, []);
  const open = useCallback(
    (item?: LiveInterviewEntry) => {
      if (!active) choose(item);
      select("call");
    },
    [active, select],
  );
  useEffect(() => {
    if (!active) return;
    setPage("call");
    setDrafts((old) => {
      const next = { ...old };
      delete next[key];
      return next;
    });
  }, [active, key]);
  const selected = active
    ? session.job?.id
    : tab === "call"
      ? draft.job?.id
      : undefined;
  const currentRound = entry?.job.id === selected ? entry : undefined;
  const nav = useMemo(
    () => ({ schedule, selected, currentRound, active, open }),
    [schedule, selected, currentRound, active, open],
  );
  const history = (job: LiveJobLink) => {
    setHistoryJob(job);
    setPage("history");
  };
  const change = (patch: Partial<Draft>) => {
    if (key && patch.job === null) {
      open();
      return;
    }
    setPage("call");
    setDrafts((old) => ({
      ...old,
      [key]: { ...old[key], ...patch },
    }));
  };
  return { nav, tab, select, key, draft, change, entry, history, historyJob };
}
