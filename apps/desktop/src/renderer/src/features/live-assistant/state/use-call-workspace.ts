import type {
  LiveInterviewEntry,
  LiveJobLink,
  LiveSession,
} from "@nestor/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { Draft } from "../setup/call-details";
import { callType } from "../setup/call-type";
import { entryKey, resolveRound, type RoundEntry } from "../schedule/schedule";
import type { LiveTab } from "../sidebar/workspace-navigation";
import { onScreen, selectedJob } from "./on-screen";
import { useInterviews, type Interviews } from "./use-interviews";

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
const NEW_ROUND = "New round";
const newRound = (job: LiveJobLink) => ({
  job,
  localKey: crypto.randomUUID(),
  round: NEW_ROUND,
  dueAt: null,
  eventId: null,
  place: null,
  done: false,
});

function useNavigation(
  schedule: Interviews,
  session: LiveSession | null,
  choose: (entry?: RoundEntry) => void,
) {
  const { local, setLocal } = schedule;
  const [page, setPage] = useState<LiveTab | null>(null);
  const [settingsOpen, showSettings] = useState(false);
  const [drawer, showDrawer] = useState(false);
  const [reviewed, setReviewed] = useState<LiveSession>();
  const [past, history] = useState<LiveJobLink | null>(null);
  const [preparing, prepare] = useState(false);
  const [starting, setStarting] = useState(false);
  const select = useCallback((next: LiveTab) => {
    showDrawer(false);
    history(null);
    showSettings(next === "settings");
    if (next === "settings") return;
    prepare(false);
    setPage(next);
  }, []);
  const review = useCallback(
    (record: LiveSession) => {
      setReviewed(record);
      select("review");
    },
    [select],
  );
  const open = useCallback(
    (item?: RoundEntry) => {
      if (session && (!item || session.roundKey === entryKey(item)))
        return select("call");
      choose(item);
      select(session ? "prep" : "call");
    },
    [session, choose, select],
  );
  /** Opens the round and starts its call, with whatever was prepared for it. */
  const begin = useCallback(
    (item: RoundEntry) => {
      open(item);
      setStarting(true);
    },
    [open],
  );
  /** Opens the job's still unnamed round before it makes another. */
  const add = useCallback(
    (job: LiveJobLink) => {
      const unnamed = local.find(
        (item) => item.job.id === job.id && item.round === NEW_ROUND,
      );
      const item = unnamed ?? newRound(job);
      if (!unnamed) setLocal((old) => [...old, item]);
      open(item);
    },
    [open, local, setLocal],
  );
  useEffect(() => {
    if (session?.id) select("call");
  }, [session?.id, select]);
  const tab = page ?? (session ? "call" : "interviews");
  return {
    select,
    review,
    reviewed,
    /** The saved call on screen got another job; it stays where it is. */
    relinked: setReviewed,
    open,
    begin,
    starting,
    setStarting,
    add,
    past,
    history,
    tab,
    settingsOpen,
    showSettings,
    drawer,
    showDrawer,
    preparing,
    prepare,
  };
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
