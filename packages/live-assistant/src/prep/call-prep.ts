import {
  LIVE_NO_JOB,
  type LiveInterview,
  type LiveInterviewBrief,
  type LiveJobLink,
  type LivePrepare,
  type LivePrepTurn,
  type LiveSession,
  type LiveSources,
} from "@nestor/contracts";
import type {
  JobPreparation,
  LiveRoutes,
  LiveServices,
  ResolveJob,
} from "../ports";
import type { SessionController } from "../session/session-controller";
import { jobDigests, postingKey } from "./job-digest";
import { compare, createQueue, roleSearch, worker } from "./prep-queue";

type Update = Partial<LiveInterviewBrief>;
type Selection = Extract<LivePrepare, { action: "select" }>;
/** What was found out about every job until Nestor closes. */
interface Known {
  digests: ReturnType<typeof jobDigests>;
  openings: Map<string, Pick<LiveInterviewBrief, "openings" | "comparison">>;
}
function prepSurface(
  services: LiveServices,
  routes: LiveRoutes,
  { type, known }: { type: "brief" | "browsing"; known: Known },
) {
  let selected: JobPreparation | undefined;
  let brief: LiveInterviewBrief | null = null;
  let generation = 0;

  function publish(next: LiveInterviewBrief | null) {
    brief = next;
    services.emit({ type, brief });
  }
  function patch(update: Update) {
    if (!brief || !selected) return;
    known.digests.keep(selected, brief.interview, update);
    publish({ ...brief, ...update });
  }
  const model = worker(patch, "model"),
    board = worker(patch, "board");
  function cancel() {
    generation++;
    model.cancel();
  }
  function bind(job?: JobPreparation, interview: LiveInterview = "general") {
    if (!job && !selected) return;
    const same = job && selected && postingKey(job) === postingKey(selected);
    if (same && brief?.interview === interview) return;
    cancel();
    board.cancel();
    if (selected && brief) known.openings.set(postingKey(selected), brief);
    selected = job;
    publish(job ? restore(job, interview, { known, services }) : null);
  }
  function preview(answer: string) {
    if (!brief?.pendingChat) return;
    brief = { ...brief, pendingChat: { ...brief.pendingChat, answer } };
    services.emit({ type: "prep-text", surface: type, answer });
  }
  const read = () => ({ generation, brief, selected });
  const enqueue = createQueue({ routes, services, model, preview }, read);
  const search = roleSearch({ services, board, enqueue }, read);
  function stop() {
    if (!brief?.pendingChat) return;
    model.cancel();
    patch(stopped(services, brief, brief.pendingChat));
  }
  /** A job was linked, before a call or in one. */
  function linked(call?: { context: string }) {
    if (brief && selected) known.digests.start(brief, selected, call);
  }
  /** What is written about this job by itself, or is being written. */
  function digested() {
    if (brief && selected) patch(known.digests.read(selected, brief.interview));
  }
  /** What a call looks up by itself. That sends the posting, so it has to be on. */
  function start(context: string, posting = false) {
    if (!posting) return;
    linked({ context });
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
  /** What the saved call it is opened from was allowed to use. */
  function hold(sources?: LiveSources) {
    if (brief && brief.sources !== sources) publish({ ...brief, sources });
  }
  const current = () => brief;
  return { bind, hold, linked, digested, start, prepare, current };
}

/** During a call another round is only looked at. */
const sumsUp = ({ browse, posting }: Selection, held?: LiveSources) =>
  !browse && (posting ?? held?.posting ?? true);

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
  const digests = jobDigests({ services, routes }, () => {
    live.digested();
    browsing.digested();
  });
  const known: Known = { digests, openings: new Map() };
  const { prepChat } = services.store;
  const live = prepSurface(services, routes, { type: "brief", known });
  const browsing = prepSurface(services, routes, { type: "browsing", known });
  function jobOf({ jobId, sessionId }: Selection) {
    // The prep that belongs to a call without a job.
    if (jobId === LIVE_NO_JOB) return withoutJob(prepChat.ofCall(sessionId));
    const job = resolve?.(jobId, false).prep;
    if (!job) throw new Error("This job has no preparation details.");
    return job;
  }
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
      const held = services.store.sources.read(input.sessionId ?? "");
      surface.bind(jobOf(input), input.interview);
      surface.hold(held);
      if (sumsUp(input, held)) surface.linked();
    },
  };
}

function restore(
  job: JobPreparation,
  interview: LiveInterview,
  { known, services }: { known: Known; services: LiveServices },
): LiveInterviewBrief {
  const { openings, comparison = null } =
    known.openings.get(postingKey(job)) ?? {};
  const { id, title } = job.facts.job;
  return {
    ...(id === LIVE_NO_JOB && title ? { sessionId: title } : {}),
    facts: job.facts,
    interview,
    chat: services.store.prepChat.list(job.facts.job),
    ...known.digests.read(job, interview),
    ...(openings ? { openings, comparison } : {}),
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

/** A call without a linked job: the person's notes are all there is to go on. */
function withoutJob(chat: LiveJobLink): JobPreparation {
  return {
    facts: {
      job: chat,
      location: "",
      pay: null,
      url: null,
      postedAt: null,
      submittedAt: null,
      team: "",
      overview: "",
      skills: [],
      board: null,
      source: "",
    },
    posting: "",
    openings: () => Promise.reject(new Error("Link a job to find roles.")),
  };
}
