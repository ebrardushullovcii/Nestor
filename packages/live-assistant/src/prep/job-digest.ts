import {
  LIVE_NO_JOB,
  type LiveInterview,
  type LiveInterviewBrief,
} from "@nestor/contracts";
import type { JobPreparation, LiveRoutes, LiveServices } from "../ports";
import { generate } from "./prep-answer";

const ACTIONS = { summary: "summarize", companySummary: "company" } as const;
type Part = keyof typeof ACTIONS;
const PARTS = Object.keys(ACTIONS) as Part[];
type Update = Partial<LiveInterviewBrief>;
interface Text {
  text?: string | undefined;
  /** By itself it is asked for once. */
  asked?: boolean;
  writing?: boolean;
}

/**
 * The role and the company in short, for every job until Nestor closes. The
 * role is told per kind of call. They are written once a job is linked, beside
 * what the person asks for, so nothing waits for them, and looking at another
 * job meanwhile doesn't stop them. A part that fails stays quiet: it has its
 * own button, and the next call tries again.
 */
export function jobDigests(
  { services, routes }: { services: LiveServices; routes: LiveRoutes },
  changed: () => void,
) {
  const texts = new Map<string, Text>();
  function textOf(part: Part, job: JobPreparation, interview: LiveInterview) {
    const round = part === "summary" ? interview : "";
    const key = [part, round, postingKey(job)].join();
    const text = texts.get(key) ?? {};
    texts.set(key, text);
    return text;
  }
  function read(job: JobPreparation, interview: LiveInterview) {
    const update: Update = { digesting: false };
    for (const part of PARTS) {
      const { text, writing } = textOf(part, job, interview);
      if (text) update[part] = text;
      if (writing) update.digesting = true;
    }
    return update;
  }
  /** Written because the person pressed its button. */
  function keep(job: JobPreparation, interview: LiveInterview, update: Update) {
    for (const part of PARTS)
      if (update[part]) textOf(part, job, interview).text = update[part];
  }
  function start(
    brief: LiveInterviewBrief,
    job: JobPreparation,
    call?: { context: string },
  ) {
    // Nothing goes out before they agreed to what a call sends.
    const allowed = services.settings().acknowledgedAt && routes.model();
    if (job.facts.job.id === LIVE_NO_JOB || !allowed) return;
    const { interview } = brief;
    const write = generate(routes, services, { brief, preview: () => {} });
    const add = async (part: Part, text: Text) => {
      const input = {
        action: ACTIONS[part],
        jobId: job.facts.job.id,
        interview,
        context: call?.context ?? "",
      };
      const { signal } = new AbortController();
      const update = await write(input, job.posting, signal);
      text.text ??= update[part];
    };
    for (const part of PARTS) {
      const text = textOf(part, job, interview);
      if (text.text || text.writing || (text.asked && !call)) continue;
      text.asked = text.writing = true;
      void add(part, text)
        .catch(() => undefined)
        .then(() => {
          text.writing = false;
          changed();
        });
    }
    changed();
  }
  return { read, keep, start };
}

/** The same as long as neither the job nor its posting changed. */
export const postingKey = ({ facts, posting }: JobPreparation) =>
  JSON.stringify([facts.job, facts.url, posting]);
