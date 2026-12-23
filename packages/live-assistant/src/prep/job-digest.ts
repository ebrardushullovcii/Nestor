import { LIVE_NO_JOB, type LiveInterviewBrief } from "@nestor/contracts";
import type { LiveRoutes } from "../live-routes";
import type { LiveServices } from "../live-services";
import { generate } from "./prep-answer";
import type { JobPreparation } from "./prep-work";

const ACTIONS = { summary: "summarize", companySummary: "company" } as const;
type Part = keyof typeof ACTIONS;

/**
 * The role and the company in short, written once a job is linked. It runs
 * beside what the person asks for, so nothing waits for it. A part that fails
 * stays quiet: each has its own button, and the next call tries again.
 */
export function jobDigest(
  { services, routes }: { services: LiveServices; routes: LiveRoutes },
  patch: (update: Partial<LiveInterviewBrief>) => void,
) {
  let running: AbortController | undefined;
  function cancel() {
    running?.abort();
    running = undefined;
  }
  function start(
    brief: LiveInterviewBrief | null,
    job: JobPreparation | undefined,
    context = "",
  ) {
    if (!brief || !job || job.facts.job.id === LIVE_NO_JOB) return;
    const missing = (Object.keys(ACTIONS) as Part[]).filter((p) => !brief[p]);
    // Nothing goes out before they agreed to what a call sends.
    const allowed = services.settings().acknowledgedAt && routes.model();
    if (running || !missing.length || !allowed) return;
    const mine = (running = new AbortController());
    const { signal } = mine;
    const write = generate(routes, services, { brief, preview: () => {} });
    const ref = { jobId: brief.facts.job.id, interview: brief.interview };
    const add = async (part: Part) => {
      const input = { ...ref, action: ACTIONS[part], context };
      const update = await write(input, job.posting, signal);
      if (!signal.aborted) patch(update);
    };
    patch({ digesting: true });
    void Promise.allSettled(missing.map(add)).then(() => {
      if (running !== mine) return;
      running = undefined;
      patch({ digesting: false });
    });
  }
  return { start, cancel };
}
