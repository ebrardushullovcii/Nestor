import { plainFailure } from "../plain-failure";
import type {
  LiveInterviewBrief,
  LiveJobFacts,
  LiveJobLink,
  LiveOpening,
} from "@nestor/contracts";

import { untilStopped } from "../answering/until-stopped";
import { isoAt, type LiveServices } from "../live-services";

export interface JobPreparation {
  facts: LiveJobFacts;
  posting: string;
  openings: (
    signal: AbortSignal,
  ) => Promise<{ roles: LiveOpening[]; source: string; partial: boolean }>;
}

/** The same as long as neither the job nor its posting changed. */
export const postingKey = ({ facts, posting }: JobPreparation) =>
  JSON.stringify([facts.job, facts.url, posting]);

/** A call without a linked job: the person's notes are all there is to go on. */
export function withoutJob(chat: LiveJobLink): JobPreparation {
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
type Update = Partial<LiveInterviewBrief>;
type Publish = (patch: Update) => void;
export function worker(publish: Publish, kind: "model" | "board") {
  let pending: AbortController | undefined;
  return {
    cancel: () => pending?.abort(),
    async run(start: Update, work: (signal: AbortSignal) => Promise<Update>) {
      pending?.abort();
      pending = new AbortController();
      const { signal } = pending;
      publish(start);
      try {
        const result = await untilStopped(signal, work(signal));
        if (!signal.aborted) publish(result);
      } catch (reason) {
        const error = plainFailure(reason);
        if (!signal.aborted)
          publish(
            kind === "model"
              ? { generating: null, pendingChat: null, error }
              : { searching: false, searchError: error },
          );
      }
    },
  };
}

export function lookup(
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
      comparison: null,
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
