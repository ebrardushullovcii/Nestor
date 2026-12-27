import { LiveInterviewKey, LivePlansSchema } from "@nestor/contracts";
import { listInterviews } from "./job-context-port";
import type { LiveAssistantHost } from "../live-assistant-host";

/** Those of Job Finder, ticked off as well when they were held with Nestor. */
function rounds({ core }: LiveAssistantHost) {
  const completed = core.completedRounds();
  return listInterviews().map((entry) =>
    completed.has(LiveInterviewKey(entry)) ? { ...entry, done: true } : entry,
  );
}

/** What was set for calls can be read without Job Finder's data. */
function readableRounds(host: LiveAssistantHost) {
  try {
    return rounds(host);
  } catch {
    return undefined;
  }
}

/** Rounds to come, and what the person set for them. */
export const roundRoutes = {
  listInterviews: rounds,
  readPlans: (host: LiveAssistantHost) =>
    host.core.plans.read(readableRounds(host)),
  savePlans: ({ core }: LiveAssistantHost, input: unknown) =>
    core.plans.save(LivePlansSchema.parse(input)),
};
