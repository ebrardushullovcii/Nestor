import type {
  LiveInterview,
  LiveInterviewBrief,
  LivePrepare,
} from "@nestor/contracts";
import type { LiveRoutes } from "../live-routes";
import type { LiveServices } from "../live-services";
import type {
  SessionController,
  ResolveJob,
} from "../session/session-controller";
import { createQueue, compare, startModels } from "./prep-queue";

import { lookup, worker, type JobPreparation } from "./prep-work";
export type { JobPreparation } from "./prep-work";
type Update = Partial<LiveInterviewBrief>;
type Selection = Extract<LivePrepare, { action: "select" | "clear" }>;
type Saved = { job: JobPreparation; brief: LiveInterviewBrief };
function samePosting(next?: JobPreparation, previous?: JobPreparation) {
  return (
    next &&
    next.facts.job.id === previous?.facts.job.id &&
    next.posting === previous.posting &&
    next.facts.url === previous.facts.url
  );
}
function prepSurface(
  services: LiveServices,
  routes: LiveRoutes,
  options: { type: "brief" | "browsing"; saved: Map<number, Saved> },
) {
  let selected: JobPreparation | undefined;
  let brief: LiveInterviewBrief | null = null;
  let generation = 0;

  function publish(next: LiveInterviewBrief | null) {
    brief = next;
    services.emit({ type: options.type, brief });
  }
  function patch(update: Update) {
    if (brief) publish({ ...brief, ...update });
  }
  const model = worker(patch, "model"),
    board = worker(patch, "board");
  function cancel() {
    generation++;
    model.cancel();
  }
  function bind(job?: JobPreparation, interview: LiveInterview = "general") {
    if (!job && !selected) return;
    if (samePosting(job, selected) && brief?.interview === interview) return;
    cancel();
    board.cancel();
    if (selected && brief)
      options.saved.set(selected.facts.job.id, { job: selected, brief });
    selected = job;
    if (!job) return publish(null);
    publish(restore(job, interview, { saved: options.saved, services }));
  }
  function preview(answer: string) {
    if (!brief?.pendingChat) return;
    brief = { ...brief, pendingChat: { ...brief.pendingChat, answer } };
    services.emit({ type: "prep-text", surface: options.type, answer });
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
  const start = (context: string) => {
    if (brief) startPreparation(brief, context, { services, enqueue, search });
  };
  async function prepare(input: Exclude<LivePrepare, Selection>) {
    if (
      !brief ||
      brief.facts.job.id !== input.jobId ||
      brief.interview !== input.interview
    )
      throw new Error("The selected interview changed.");
    if (input.action === "clearChat") {
      cancel();
      services.store.prepChat.clear(brief.facts.job);
      return patch({
        chat: [],
        pendingChat: null,
        generating: null,
        error: null,
      });
    }
    if (input.action === "openings") return search(input.region);
    return enqueue(input);
  }
  return { bind, start, prepare, current: () => brief };
}

export function createInterviewPrep(
  services: LiveServices,
  routes: LiveRoutes,
  resolve?: ResolveJob,
) {
  const saved = new Map<number, Saved>();
  const live = prepSurface(services, routes, { type: "brief", saved });
  const browsing = prepSurface(services, routes, { type: "browsing", saved });
  return {
    ...live,
    browsing: browsing.current,
    clear() {
      browsing.bind();
      live.bind();
    },
    async prepare(input: LivePrepare, session: SessionController) {
      const browse = "browse" in input && input.browse;
      const surface = browse ? browsing : live;
      if (browse && !session.current()) throw new Error("The call ended.");
      if (input.action !== "clear" && input.action !== "select")
        return surface.prepare(input);
      if (session.current() && !browse)
        throw new Error("End the call before changing jobs.");
      if (input.action === "clear") return live.bind();
      const job = resolve?.(input.jobId, false).prep;
      if (!job) throw new Error("This job has no preparation details.");
      return surface.bind(job, input.interview);
    },
  };
}

function restore(
  job: JobPreparation,
  interview: LiveInterview,
  { saved, services }: { saved: Map<number, Saved>; services: LiveServices },
): LiveInterviewBrief {
  const cached = saved.get(job.facts.job.id);
  const old = samePosting(job, cached?.job) ? cached?.brief : null;
  const chat = services.store.prepChat.list(job.facts.job);
  return {
    facts: job.facts,
    interview,
    chat,
    ...(old?.interview === interview && old.summary
      ? { summary: old.summary }
      : {}),
    ...(old?.companySummary ? { companySummary: old.companySummary } : {}),
    ...(old?.openings
      ? { openings: old.openings, comparison: old.comparison ?? null }
      : {}),
  };
}

function startPreparation(
  brief: LiveInterviewBrief,
  context: string,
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
  const settings = services.settings();
  startModels(brief, context, { services, enqueue });
  if (brief.searching) return;
  if (settings.autoRoles && !brief.openings) void search("");
  else if (settings.autoCompare && brief.generating !== "compare")
    void compare(brief, services, enqueue);
}
