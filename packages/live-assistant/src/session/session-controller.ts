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
  readonly setPaused: (paused: boolean) => LiveSession;
  readonly end: (status: "ended" | "interrupted") => LiveSession | null;
  readonly nextLineSeq: () => number;
  readonly nextTurnSeq: () => number;
}

function defaultTitle(ms: number): string {
  // The clock on the wall, not UTC.
  const local = ms - new Date(ms).getTimezoneOffset() * 60_000;
  return `Call ${isoAt(local).slice(0, 16).replace("T", " ")}`;
}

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

export type ResolveJob = (
  id: number,
  resume: boolean,
  includePosting?: boolean,
) => { job: LiveJobLink; context: string; prep?: JobPreparation };
export function createSessionController(
  services: LiveServices,
  routes: LiveRoutes,
  {
    resolveJob,
    prep,
  }: {
    resolveJob: ResolveJob | undefined;
    prep: ReturnType<typeof createInterviewPrep>;
  },
): SessionController {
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

  return {
    current: () => session,
    context,
    epoch: () => epoch,
    start(input) {
      if (session) throw new Error("A call is already running. End it first.");
      const linked = input.jobId
        ? resolveJob?.(input.jobId, input.includeResume, input.includePosting)
        : undefined;
      if (input.jobId && !linked) throw new Error("Job Finder is unavailable.");
      const next = newSession(services, input, linked);
      services.store.insertSession(next);
      if (linked) prep.bind(linked.prep, input.interview);
      else prep.adopt(next.id, input.interview);
      services.emit({ type: "history" });
      replace(next);
      context.start(next.id, input, linked);
      prep.start(input.context);
      return next;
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
      services.emit({ type: "history" });
      return ended;
    },
    nextLineSeq() {
      const open = requireOpen();
      session = { ...open, lineCount: open.lineCount + 1 };
      return open.lineCount;
    },
    nextTurnSeq() {
      const open = requireOpen();
      session = { ...open, turnCount: open.turnCount + 1 };
      return open.turnCount;
    },
  };
}
