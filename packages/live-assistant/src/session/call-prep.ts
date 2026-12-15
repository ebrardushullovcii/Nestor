import type {
  LiveInterview,
  LiveInterviewBrief,
  LiveJobFacts,
  LiveOpening,
  LivePrepare,
} from "@nestor/contracts";
import type { LiveRoutes } from "../live-routes";
import { isoAt, type LiveServices } from "../live-services";
import type { SessionController, ResolveJob } from "./session-controller";
import { generate } from "./prep-answer";

export interface JobPreparation {
  facts: LiveJobFacts;
  posting: string;
  openings: (
    signal: AbortSignal,
  ) => Promise<{ roles: LiveOpening[]; source: string; partial: boolean }>;
}
type Update = Partial<LiveInterviewBrief>;
type Publish = (patch: Update) => void;
function worker(publish: Publish, kind: "model" | "board") {
  let pending: AbortController | undefined;
  return {
    cancel: () => pending?.abort(),
    async run(start: Update, work: (signal: AbortSignal) => Promise<Update>) {
      pending?.abort();
      pending = new AbortController();
      const { signal } = pending;
      publish(start);
      try {
        const result = await work(signal);
        if (!signal.aborted) publish(result);
      } catch (reason) {
        const error = reason instanceof Error ? reason.message : String(reason);
        if (!signal.aborted)
          publish(
            kind === "model"
              ? { generating: null, error }
              : { searching: false, searchError: error },
          );
      }
    },
  };
}

function lookup(
  job: JobPreparation,
  region: string,
  clock: LiveServices["clock"],
) {
  return async (signal: AbortSignal): Promise<Update> => {
    const { roles, source, partial } = await job.openings(signal);
    const matches = roles.filter((role) =>
      role.location.toLowerCase().includes(region.toLowerCase()),
    );
    return {
      searching: false,
      openings: {
        roles: matches.slice(0, 12),
        region,
        source,
        checkedAt: isoAt(clock()),
        more: partial || matches.length > 12,
      },
    };
  };
}

function samePosting(next?: JobPreparation, previous?: JobPreparation) {
  return (
    next &&
    next.facts.job.id === previous?.facts.job.id &&
    next.posting === previous.posting &&
    next.facts.url === previous.facts.url
  );
}
function comparison(brief: LiveInterviewBrief) {
  return {
    ...(brief.openings ? { openings: brief.openings } : {}),
    searching: !!brief.searching,
    searchError: brief.searchError ?? null,
  };
}

export function createInterviewPrep(
  services: LiveServices,
  routes: LiveRoutes,
  resolve?: ResolveJob,
) {
  let brief: LiveInterviewBrief | null = null;
  let selected: JobPreparation | undefined;
  function publish(next: LiveInterviewBrief | null) {
    brief = next;
    services.emit({ type: "brief", brief });
  }
  const patch: Publish = (update) => {
    if (brief) publish({ ...brief, ...update });
  };
  const model = worker(patch, "model");
  const board = worker(patch, "board");

  function bind(job?: JobPreparation, interview: LiveInterview = "general") {
    if (!job && !selected) return;
    const sameJob = samePosting(job, selected);
    if (sameJob && brief?.interview === interview) return;
    model.cancel();
    if (!sameJob) board.cancel();
    selected = job;
    if (!job) return publish(null);
    const retained = sameJob && brief ? comparison(brief) : {};
    const chat = services.store.prepChat.list(job.facts.job);
    publish({ facts: job.facts, interview, chat, ...retained });
  }

  function select(
    input: Extract<LivePrepare, { action: "select" | "clear" }>,
    session: SessionController,
  ) {
    if (session.current())
      throw new Error("End the call before changing jobs.");
    if (input.action === "clear") return bind();
    const job = resolve?.(input.jobId, false).prep;
    if (!job) throw new Error("This job has no preparation details.");
    return bind(job, input.interview);
  }
  return {
    bind,
    current: () => brief,
    async prepare(input: LivePrepare, session: SessionController) {
      if (input.action === "clear" || input.action === "select")
        return select(input, session);
      if (
        !selected ||
        !brief ||
        brief.facts.job.id !== input.jobId ||
        brief.interview !== input.interview
      )
        throw new Error("The selected interview changed.");
      if (input.action === "clearChat") {
        model.cancel();
        services.store.prepChat.clear(brief.facts.job);
        return patch({ chat: [], generating: null, error: null });
      }
      if (input.action === "openings")
        return board.run(
          { searching: true, searchError: null },
          lookup(selected, input.region, services.clock),
        );
      const ask = generate(routes, services, brief);
      const { posting } = selected;
      return model.run({ generating: input.action, error: null }, (signal) =>
        ask(input, posting, signal),
      );
    },
  };
}
