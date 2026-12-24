import { createAnswerContext } from "./answer-context";
import type {
  LiveJobLink,
  LiveSession,
  LiveStartSessionInputSchema,
} from "@nestor/contracts";
import type { LiveRoutes } from "../live-routes";
import type { JobPreparation, createInterviewPrep } from "../prep/call-prep";
import { isoAt, type LiveServices } from "../live-services";

/**
 * The one open session and its counters. `epoch` changes on every pause,
 * resume and end, so work started before it can tell it is stale.
 */
export interface SessionController {
  readonly current: () => LiveSession | null;
  readonly epoch: () => number;
  readonly start: (
    input: typeof LiveStartSessionInputSchema._output,
  ) => LiveSession;
  readonly context: ReturnType<typeof createAnswerContext>;
  /** Links the running call to a job, or to none, as if it had started so. */
  readonly link: (jobId: number | null, roundKey?: string) => void;
  readonly setPaused: (paused: boolean) => LiveSession;
  readonly end: (status: "ended" | "interrupted") => LiveSession | null;
  readonly nextLineSeq: () => number;
  readonly nextTurnSeq: () => number;
}

const defaultTitle = (ms: number) =>
  "Call, " +
  new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

function newSession(
  services: LiveServices,
  input: Parameters<SessionController["start"]>[0],
  linked?: { job: LiveJobLink },
): LiveSession {
  const now = services.clock();
  return {
    id: services.newId(),
    status: "active",
    ...(input.roundKey ? { roundKey: input.roundKey } : {}),
    interview: input.interview,
    ...(linked ? { job: linked.job } : {}),
    title:
      input.title ||
      (linked
        ? `${linked.job.company} — ${linked.job.title}`
        : defaultTitle(now)),
    context: input.context,
    startedAt: isoAt(now),
    endedAt: null,
    lineCount: 0,
    turnCount: 0,
  };
}

type Resolved = { job: LiveJobLink; context: string; prep: JobPreparation };
/** `context`: the posting and the CV as one text, as asked for. */
export type ResolveJob = (
  id: number,
  resume: boolean,
  includePosting?: boolean,
) => Resolved;

interface JobDeps {
  resolveJob: ResolveJob | undefined;
  prep: ReturnType<typeof createInterviewPrep>;
}
function findJob({ resolveJob }: JobDeps, id: number): Resolved {
  const job = resolveJob?.(id, false);
  if (!job) throw new Error("Job Finder is unavailable.");
  return job;
}

/** The same call with another job, or without one. */
function relinked(
  open: LiveSession,
  job: LiveJobLink | undefined,
  roundKey: string | undefined,
) {
  const next = { ...open };
  delete next.job;
  delete next.roundKey;
  return job ? { ...next, job, ...(roundKey ? { roundKey } : {}) } : next;
}

/** Linked to a round, it has that one's notes, unless it has its own. */
function prepared(
  { store }: LiveServices,
  before: LiveSession,
  to: { job?: LiveJobLink; roundKey: string | undefined },
) {
  const open = relinked(before, to.job, to.roundKey);
  const plan = store.plans.of(open.roundKey);
  if (!plan?.context || open.context) return { call: open, plan };
  store.plans.giveNotes(open.id, plan.context);
  return { call: { ...open, context: plan.context }, plan };
}

/** The call has another job, also in the list of calls. */
function announce({ emit }: LiveServices, session: LiveSession) {
  emit({ type: "session", session });
  emit({ type: "history" });
}

export function createSessionController(
  services: LiveServices,
  routes: LiveRoutes,
  deps: JobDeps,
): SessionController {
  const { prep } = deps;
  let session: LiveSession | null = null;
  const context = createAnswerContext(services, routes);
  let epoch = 0;

  function replace(next: LiveSession): LiveSession {
    session = next;
    epoch += 1;
    services.emit({ type: "session", session: next });
    return next;
  }

  function requireOpen(): LiveSession {
    if (!session) throw new Error("No call is running.");
    return session;
  }

  /** The number of the next line or turn. */
  function count(what: "lineCount" | "turnCount"): number {
    const open = requireOpen();
    session = { ...open, [what]: open[what] + 1 };
    return open[what];
  }

  return {
    current: () => session,
    context,
    epoch: () => epoch,
    start(input) {
      if (session) throw new Error("A call is already running. End it first.");
      const linked = input.jobId ? findJob(deps, input.jobId) : undefined;
      const next = newSession(services, input, linked);
      services.store.insertSession(next);
      if (!linked) prep.adopt(next.id);
      prep.link(next, linked?.prep);
      services.emit({ type: "history" });
      replace(next);
      context.start(next.id, input, linked);
      prep.start(input.context, context.current()?.posting);
      return next;
    },
    link(jobId, roundKey) {
      const linked = jobId ? findJob(deps, jobId) : undefined;
      // The same call goes on, so nothing that is running becomes stale.
      const before = requireOpen();
      const next = prepared(services, before, { ...linked, roundKey });
      session = next.call;
      services.store.linkJob(session.id, linked?.job, session.roundKey);
      prep.link(session, linked?.prep);
      context.link(session, linked, !!before.job);
      if (next.plan) context.setSources(next.plan);
      announce(services, session);
      prep.start(session.context, context.current()?.posting);
    },
    setPaused(paused) {
      const open = requireOpen();
      const status = paused ? "paused" : "active";
      services.store.setSessionStatus(open.id, status, null);
      context.compaction?.pause(paused);
      return replace({ ...open, status });
    },
    end(status) {
      if (!session) return null;
      const ended: LiveSession = {
        ...session,
        status,
        endedAt: isoAt(services.clock()),
      };
      services.store.setSessionStatus(ended.id, status, ended.endedAt);
      session = null;
      context.clear();
      epoch += 1;
      services.emit({ type: "session", session: null });
      services.pictures?.clean();
      services.emit({ type: "history" });
      return ended;
    },
    nextLineSeq: () => count("lineCount"),
    nextTurnSeq: () => count("turnCount"),
  };
}
