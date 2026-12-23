import type { LiveInterviewBrief, LivePrepare } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { LiveRoutes } from "../live-routes";
import { lookup, type worker, type JobPreparation } from "./prep-work";
import { generate } from "./prep-answer";
type Request = Extract<
  LivePrepare,
  { action: "ask" | "summarize" | "company" | "compare" }
>;
export function createQueue(
  {
    routes,
    services,
    model,
    preview,
  }: {
    routes: LiveRoutes;
    services: LiveServices;
    model: ReturnType<typeof worker>;
    preview: (answer: string) => void;
  },
  read: () => {
    generation: number;
    brief: LiveInterviewBrief | null;
    selected: JobPreparation | undefined;
  },
) {
  let last = -1;
  let pending: Promise<void> | undefined;
  // Serialize model calls so a board response cannot cancel a question or brief.
  return function enqueue(input: Request, enabled = () => true) {
    const { generation: token, brief } = read();
    const openings = brief?.openings;
    const run = async () => {
      const { generation, brief, selected } = read();
      if (token !== generation || !brief || !selected || !enabled()) return;
      if (
        input.action === "compare" &&
        (!openings?.roles.length || brief.openings !== openings)
      )
        return;
      const ask = generate(routes, services, { brief, preview });
      const { posting } = selected;
      const pendingChat =
        input.action === "ask"
          ? { question: input.question, answer: "" }
          : null;
      await model.run(
        { generating: input.action, pendingChat, error: null },
        async (signal) => ({
          generating: null,
          pendingChat: null,
          ...(await ask(input, posting, signal)),
        }),
      );
    };
    pending = last === token && pending ? pending.then(run) : run();
    last = token;
    return pending;
  };
}
export function compare(
  brief: LiveInterviewBrief,
  services: LiveServices,
  enqueue: ReturnType<typeof createQueue>,
) {
  if (!brief?.openings?.roles.length || brief.comparison) return;
  return enqueue(
    {
      action: "compare",
      jobId: brief.facts.job.id,
      interview: brief.interview,
    },
    () => services.settings().autoCompare,
  );
}

/** Other roles there, and how they compare when that is wanted. */
export function roleSearch(
  {
    services,
    board,
    enqueue,
  }: {
    services: LiveServices;
    board: ReturnType<typeof worker>;
    enqueue: ReturnType<typeof createQueue>;
  },
  read: () => {
    brief: LiveInterviewBrief | null;
    selected: JobPreparation | undefined;
  },
) {
  return async (region: string) => {
    const { selected: job, brief: before } = read();
    if (!job || !before) return;
    const automatic = services.settings().autoCompare;
    await board.run(
      { searching: true, searchError: null },
      lookup(job, region, services.clock),
    );
    const { selected, brief } = read();
    const found = brief?.openings !== before.openings;
    if (selected === job && brief && found && automatic)
      await compare(brief, services, enqueue);
  };
}
