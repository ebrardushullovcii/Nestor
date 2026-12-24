import type { LiveInterviewEntry, LiveSession } from "@nestor/contracts";
import { useEffect, useMemo, useState } from "react";
import type { Draft } from "../setup/call-details";
import { callType } from "../setup/call-type";
import { entryKey, resolveRound, type RoundEntry } from "../schedule/schedule";
import { onScreen, selectedJob } from "./on-screen";
import { useInterviews, type Interviews } from "./use-interviews";
import { useNavigation } from "./use-navigation";

export type CallWorkspace = ReturnType<typeof useCallWorkspace>;

function initialDraft(entry?: LiveInterviewEntry): Draft {
  return {
    title: entry?.round?.slice(0, 200) ?? "",
    context: "",
    job: entry?.job ?? null,
    interview: entry ? callType(entry.round) : "general",
    resume: false,
    posting: true,
    prep: false,
    summaries: false,
  };
}

function useRoundDraft(schedule: Interviews, session: LiveSession | null) {
  const active = !!session;
  const [choice, choose] = useState<RoundEntry>();
  const key = choice ? entryKey(choice) : "";
  const [drafts, setDrafts] = useState<Record<string, Partial<Draft>>>({});
  const entry = useMemo<RoundEntry | undefined>(
    () => (choice?.localKey ? choice : resolveRound(choice, schedule.entries)),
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
  const started = session?.id;
  const startedKey = session?.roundKey ?? "";
  const { setLocal } = schedule;
  useEffect(() => {
    if (!started) return;

    setDrafts((old) => {
      const next = { ...old };
      delete next[startedKey];
      return next;
    });
    setLocal((rows) => rows.filter((row) => row.localKey !== startedKey));
  }, [started, startedKey, setLocal]);

  function update(patch: Partial<Draft>) {
    if (choice?.localKey && patch.title !== undefined)
      setLocal((rows) =>
        rows.map((row) =>
          row.localKey === choice.localKey
            ? { ...row, round: patch.title ?? "" }
            : row,
        ),
      );
    setDrafts((old) => ({
      ...old,
      [key]: { ...old[key], ...patch },
    }));
  }

  return { key, draft, entry, choose, update };
}

export function useCallWorkspace(
  session: LiveSession | null,
  status = session?.status === "paused" ? "Paused" : "Listening",
  historyVersion = 0,
) {
  const schedule = useInterviews(historyVersion);

  const active = !!session;
  const { key, draft, entry, choose, update } = useRoundDraft(
    schedule,
    session,
  );
  const navigation = useNavigation(schedule, session, choose);
  const { open, begin, review, add, tab, reviewed, select } = navigation;
  const showingCall = tab === "call" && active;
  const selected = selectedJob(
    showingCall ? session : null,
    tab === "review" ? reviewed : undefined,
    draft,
  );
  const nav = {
    schedule,
    selected,
    active,
    session,
    open,
    opening: navigation.opening,
    begin,
    review,
    pastCalls: navigation.history,
    add,
    status,
    historyVersion,
    agenda: (day: number | null) => {
      schedule.setDay(day);
      select("schedule");
    },
    ...onScreen(tab, { active, round: key, reviewed }),
    drawer: navigation.drawer,
    showDrawer: navigation.showDrawer,
  };
  const change = (patch: Partial<Draft>) => {
    if (key && patch.job === null) {
      open();
      return;
    }

    select(active ? "prep" : "call");
    update(patch);
  };
  return { ...navigation, nav, key, draft, entry, change };
}
