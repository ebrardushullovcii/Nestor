import {
  LivePlansDated,
  LiveSourceDefaults,
  LiveSourcesFor,
  LiveSourcesSchema,
  type LiveCallPlan,
  type LiveInterviewEntry,
  type LiveJobLink,
  type LiveSession,
} from "@nestor/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Draft } from "../setup/call-details";
import { callType } from "../setup/call-type";
import {
  entryKey,
  isOpen,
  nearRound,
  resolveRound,
  type RoundEntry,
} from "../schedule/round-entries";
import { useInterviews, type Interviews } from "./use-interviews";
import { useNavigation, type LiveTab } from "./use-navigation";
import { usePlans, type Plans } from "./use-plans";

const without = <T>(all: Record<string, T>, key: string) =>
  Object.fromEntries(Object.entries(all).filter(([one]) => one !== key));

export type CallWorkspace = ReturnType<typeof useCallWorkspace>;

export type JobNavigation = CallWorkspace["nav"];

/** What is set for a call. The rest is as Nestor offers it, with its job or without. */
function draftOf(
  entry: LiveInterviewEntry | undefined,
  plan: LiveCallPlan = {},
): Draft {
  const { job = entry?.job } = plan;
  return {
    title: entry?.round?.slice(0, 200) ?? "",
    context: "",
    interview: entry ? callType(entry.round) : "general",
    ...LiveSourceDefaults(!!job),
    ...plan,
    job: job ?? null,
  };
}

/** What a call was started or linked with is used up, once it is read. */
function useUsedUp(
  { setCalls, setRounds, ready }: Plans,
  session: LiveSession | null,
  choose: (change: (now?: RoundEntry) => RoundEntry | undefined) => void,
) {
  const [opened] = useState(Date.now);
  const seen = useRef<string>(undefined);
  const id = session?.id;
  const key = session?.roundKey ?? "";
  const since = session ? Date.parse(session.startedAt) : 0;
  useEffect(() => {
    if (!id || !ready) return;
    const starts = seen.current !== id && since >= opened;
    seen.current = id;
    // A call that lost its round has nothing to do with what is set for a new call.
    if (!key && !starts) return;
    setCalls((old) => without(old, key));
    setRounds((rows) => rows.filter((row) => row.id !== key));
    // Else its page is back for a moment when the call ends, with nothing set.
    choose((now) => (now && entryKey(now) === key ? undefined : now));
  }, [id, key, since, opened, ready, setCalls, setRounds, choose]);
}

function useRoundDraft(
  plans: Plans,
  schedule: Interviews,
  session: LiveSession | null,
) {
  const { calls: drafts, setCalls: setDrafts, setRounds, ready } = plans;
  const [choice, choose] = useState<RoundEntry>();
  const key = choice ? entryKey(choice) : "";
  const entry = useMemo<RoundEntry | undefined>(
    () => (choice?.localKey ? choice : resolveRound(choice, schedule.entries)),
    [choice, schedule.entries],
  );
  const draft = draftOf(entry ?? choice, drafts[key]);
  useEffect(() => {
    // A job awaiting its first date has just acquired a tracker event.
    if (choice && entry && choice.eventId !== entry.eventId) choose(entry);
  }, [choice, entry]);
  useEffect(() => {
    if (ready) setDrafts((old) => LivePlansDated(old, schedule.entries));
  }, [ready, schedule.entries, setDrafts]);
  useUsedUp(plans, session, choose);

  function update(patch: Partial<Draft>) {
    const { title } = patch;
    if (choice?.localKey && title !== undefined)
      setRounds((rows) =>
        rows.map((row) =>
          row.id === choice.localKey ? { ...row, name: title } : row,
        ),
      );
    setDrafts((old) => ({
      ...old,
      [key]: { ...old[key], ...patch },
    }));
  }

  /** A new call that is not the chosen round, about this job. */
  function another(job: LiveJobLink, sources: Partial<Draft>) {
    setDrafts((old) => {
      const mine = old[""];
      // Notes about another job stay out of it.
      const kept = mine?.job && mine.job.id !== job.id ? {} : mine;
      return { ...old, "": { ...kept, ...sources, job } };
    });
  }
  /** The new call turned out to be this round. What is already set for the round wins. */
  function adopt(round: RoundEntry) {
    const at = entryKey(round);
    setDrafts(({ "": mine = {}, ...old }) => {
      const now = { ...LiveSourceDefaults(!!mine.job), ...mine };
      const sources = LiveSourcesFor(LiveSourcesSchema.parse(now), {
        before: !!mine.job,
        now: true,
      });
      const set = old[at];
      const context = set?.context || (mine.context ?? "");
      return { ...old, [at]: { ...sources, ...set, context } };
    });
  }

  /** A round the person added, with what was set for it. */
  function forget(id: string) {
    setRounds((rows) => rows.filter((row) => row.id !== id));
    setDrafts((old) => without(old, id));
    choose(undefined);
  }

  return { key, draft, entry, choose, update, another, adopt, forget };
}

/** The round about now of a job that was just linked, like for one linked during its call. */
const roundNow = (
  { entries, now }: Interviews,
  before: LiveJobLink | null,
  job: LiveJobLink | null | undefined,
) =>
  job && job.id !== before?.id
    ? nearRound(
        entries.filter((row) => isOpen(row) && row.job.id === job.id),
        now,
      )
    : undefined;

export function useCallWorkspace(
  session: LiveSession | null,
  status = session?.status === "paused" ? "Paused" : "Listening",
  historyVersion = 0,
) {
  const plans = usePlans();
  const schedule = useInterviews(historyVersion, plans.rounds);

  const active = !!session;
  const round = useRoundDraft(plans, schedule, session);
  const { key, draft, entry, choose, update, another, adopt } = round;
  const navigation = useNavigation(plans, session, choose);
  const { open, begin, review, add, tab, reviewed, select } = navigation;
  const showingCall = tab === "call" && active;
  const selected = selectedJob(
    showingCall ? session : null,
    tab === "review" ? reviewed : undefined,
    draft,
  );
  const nav = {
    schedule,
    namedDraft: active ? undefined : matchingDraft(plans, schedule.query),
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
    const near = active ? undefined : roundNow(schedule, draft.job, patch.job);
    if (near) return isRound(near);
    // A scheduled round keeps its job. With another one, or none, it is a new call.
    if (key && patch.job !== undefined && patch.job?.id !== draft.job?.id) {
      if (patch.job) another(patch.job, patch);
      open();
      return;
    }

    select(active ? "prep" : "call");
    update(patch);
  };
  const isRound = (now: RoundEntry) => {
    adopt(now);
    open(now);
  };
  const removeRound = (id: string) => {
    round.forget(id);
    select("interviews");
  };
  const { ready, problem } = plans;
  return {
    ...navigation,
    ready,
    problem,
    nav,
    key,
    draft,
    entry,
    change,
    isRound,
    removeRound,
  };
}

function matchingDraft({ calls }: Plans, query: string) {
  const title = calls[""]?.title?.trim();
  return title?.toLowerCase().includes(query.trim().toLowerCase())
    ? title
    : undefined;
}

/** The one call or round the page shows. On the other pages there is none. */
function onScreen(
  tab: LiveTab,
  {
    active,
    round,
    reviewed,
  }: { active: boolean; round: string; reviewed: LiveSession | undefined },
) {
  const running = tab === "call" && active;
  const setup = tab === "prep" || (tab === "call" && !active);
  return {
    showingLive: running,
    showingSchedule: tab === "schedule",
    selectedKey: setup ? round : undefined,
    reviewId: tab === "review" ? reviewed?.id : undefined,
  };
}

/** The job whose rounds are open in the sidebar. */
function selectedJob(
  session: LiveSession | null,
  reviewed: LiveSession | undefined,
  draft: Draft,
) {
  const current = session ?? reviewed;
  return current ? current.job?.id : draft.job?.id;
}
