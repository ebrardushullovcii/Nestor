import {
  LIVE_NO_JOB,
  type LiveInterview,
  type LiveInterviewBrief,
  type LivePrepare,
  type LivePrepTurn,
  type LiveSession,
} from "@nestor/contracts";
import type { LiveRoutes } from "../live-routes";
import type { LiveServices } from "../live-services";
import type {
  SessionController,
  ResolveJob,
} from "../session/session-controller";
import { jobDigest } from "./job-digest";
import { createQueue, compare } from "./prep-queue";

import { lookup, withoutJob, worker, type JobPreparation } from "./prep-work";
export type { JobPreparation } from "./prep-work";
type Update = Partial<LiveInterviewBrief>;
const chatKey = ({ facts }: JobPreparation) => JSON.stringify(facts.job);
type Selection = Extract<LivePrepare, { action: "select" }>;
type Saved = { job: JobPreparation; brief: LiveInterviewBrief };
function samePosting(next?: JobPreparation, previous?: JobPreparation) {
  return (
    next &&
    next.facts.job.id === previous?.facts.job.id &&
    next.facts.job.title === previous.facts.job.title &&
    next.posting === previous.posting &&
    next.facts.url === previous.facts.url
  );
}
function prepSurface(
  services: LiveServices,
  routes: LiveRoutes,
  { type, saved }: { type: "brief" | "browsing"; saved: Map<string, Saved> },
) {
  let selected: JobPreparation | undefined;
  let brief: LiveInterviewBrief | null = null;
  let generation = 0;

  function publish(next: LiveInterviewBrief | null) {
    brief = next;
    services.emit({ type, brief });
  }
  function patch(update: Update) {
    if (brief) publish({ ...brief, ...update });
  }
  const model = worker(patch, "model"),
    board = worker(patch, "board");
  const digest = jobDigest({ services, routes }, patch);
  function cancel() {
    generation++;
    model.cancel();
  }
  function bind(job?: JobPreparation, interview: LiveInterview = "general") {
    if (!job && !selected) return;
    if (samePosting(job, selected) && brief?.interview === interview) return;
    cancel();
    board.cancel();
    digest.cancel();
    if (selected && brief)
      saved.set(chatKey(selected), { job: selected, brief });
    selected = job;
    publish(job ? restore(job, interview, { saved, services }) : null);
  }
  function preview(answer: string) {
    if (!brief?.pendingChat) return;
    brief = { ...brief, pendingChat: { ...brief.pendingChat, answer } };
    services.emit({ type: "prep-text", surface: type, answer });
  }
  const enqueue = createQueue({ routes, services, model, preview }, () => ({
    generation,
    brief,
    selected,
  }));
  async function search(region: string) {
    if (!selected || !brief) return;
    const job = selected;
    const previous = brief.openings;
    const automatic = services.settings().autoCompare;
    await board.run(
      { searching: true, searchError: null },
      lookup(job, region, services.clock),
    );
    if (selected !== job || !brief || previous === brief.openings || !automatic)
      return;
    await compare(brief, services, enqueue);
  }
  function stop() {
    if (!brief?.pendingChat) return;
    model.cancel();
    patch(stopped(services, brief, brief.pendingChat));
  }
  /** A job was linked, before a call or in one. */
  const linked = (notes?: string) => digest.start(brief, selected, notes);
  function start(context: string) {
    linked(context);
    if (brief) lookUpRoles(brief, { services, enqueue, search });
  }
  async function prepare(input: Exclude<LivePrepare, Selection>) {
    if (!brief || !shows(brief, input))
      throw new Error("The selected interview changed.");
    if (input.action === "clearChat") {
      cancel();
      return patch(cleared(services, brief));
    }
    if (input.action === "openings") return search(input.region);
    if (input.action === "stop") return stop();
    // The next question doesn't wait for the answer before it.
    if (input.action === "ask") stop();
    return enqueue(input);
  }
  return { bind, linked, start, prepare, current: () => brief };
}

const shows = ({ facts, interview }: LiveInterviewBrief, input: LivePrepare) =>
  facts.job.id === input.jobId && interview === input.interview;

const IDLE = { pendingChat: null, generating: null } as const;

function cleared({ store }: LiveServices, { facts }: LiveInterviewBrief) {
  store.prepChat.clear(facts.job);
  return { ...IDLE, chat: [], error: null };
}

/** What is written stays in the chat, so it can be asked again. */
function stopped(
  { store }: LiveServices,
  { facts, chat = [] }: LiveInterviewBrief,
  written: LivePrepTurn,
) {
  const turn = { ...written, stopped: true };
  store.prepChat.append(facts.job, turn);
  return { ...IDLE, chat: [...chat, turn] };
}

export function createInterviewPrep(
  services: LiveServices,
  routes: LiveRoutes,
  resolve?: ResolveJob,
) {
  const saved = new Map<string, Saved>();
  const { prepChat } = services.store;
  const live = prepSurface(services, routes, { type: "brief", saved });
  const browsing = prepSurface(services, routes, { type: "browsing", saved });
  /** The prep that belongs to a call without a job. */
  return {
    ...live,
    browsing: browsing.current,
    clear() {
      browsing.bind();
      live.bind();
    },
    /** A call without a job starts: the prep made for it becomes its own. */
    adopt: prepChat.keep,
    /** The prep of a running call: its job's, or its own without one. */
    link: ({ id, interview }: LiveSession, job?: JobPreparation) =>
      live.bind(job ?? withoutJob(prepChat.ofCall(id)), interview),
    async prepare(input: LivePrepare, session: SessionController) {
      const browse = "browse" in input && input.browse;
      const surface = browse ? browsing : live;
      if (browse && !session.current()) throw new Error("The call ended.");
      if (input.action !== "select") return surface.prepare(input);
      if (session.current() && !browse)
        throw new Error("End the call before changing jobs.");
      if (input.jobId === LIVE_NO_JOB)
        return surface.bind(
          withoutJob(prepChat.ofCall(input.sessionId)),
          input.interview,
        );
      const job = resolve?.(input.jobId, false).prep;
      if (!job) throw new Error("This job has no preparation details.");
      surface.bind(job, input.interview);
      // During a call another round is only looked at.
      if (!browse) surface.linked();
    },
  };
}

/** What was already found out about this job. A summary fits one call type. */
function found(
  old: LiveInterviewBrief | null | undefined,
  interview: LiveInterview,
) {
  if (!old) return {};
  const { summary, companySummary, openings, comparison = null } = old;
  return {
    ...(old.interview === interview && summary ? { summary } : {}),
    ...(companySummary ? { companySummary } : {}),
    ...(openings ? { openings, comparison } : {}),
  };
}

function restore(
  job: JobPreparation,
  interview: LiveInterview,
  { saved, services }: { saved: Map<string, Saved>; services: LiveServices },
): LiveInterviewBrief {
  const cached = saved.get(chatKey(job));
  const old = samePosting(job, cached?.job) ? cached?.brief : null;
  const chat = services.store.prepChat.list(job.facts.job);
  const { id, title } = job.facts.job;
  return {
    ...(id === LIVE_NO_JOB && title ? { sessionId: title } : {}),
    facts: job.facts,
    interview,
    chat,
    ...found(old, interview),
  };
}

function lookUpRoles(
  brief: LiveInterviewBrief,
  {
    services,
    enqueue,
    search,
  }: {
    services: LiveServices;
    enqueue: ReturnType<typeof createQueue>;
    search: (region: string) => Promise<void>;
  },
) {
  if (brief.facts.job.id === LIVE_NO_JOB || brief.searching) return;
  const settings = services.settings();
  if (settings.autoRoles && !brief.openings) void search("");
  else if (settings.autoCompare && brief.generating !== "compare")
    void compare(brief, services, enqueue);
}
