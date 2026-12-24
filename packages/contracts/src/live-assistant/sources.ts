import { z } from "zod";

/** What live answers know besides the call itself, each on or off. */
export const LiveSourcesSchema = z.object({
  posting: z.boolean(),
  /** What the employer received, else the base CV. Also without a job. */
  resume: z.boolean(),
  prep: z.boolean(),
  /** "My examples". */
  examples: z.boolean(),
  /** Summaries of earlier rounds for the same job. */
  summaries: z.boolean(),
});
export type LiveSources = z.infer<typeof LiveSourcesSchema>;

export const LiveSourcesPatchSchema = LiveSourcesSchema.partial();
export type LiveSourcesPatch = z.infer<typeof LiveSourcesPatchSchema>;

/** What is on until the person says otherwise, before a call and when a job is linked in one. */
export const LiveSourceDefaults = (linked: boolean): LiveSources => ({
  posting: linked,
  resume: linked,
  prep: true,
  examples: false,
  summaries: linked,
});

/** When the job changes. What the person chose stays, except where a job makes the difference. */
export const LiveSourcesFor = (
  now: LiveSources,
  linked: { before: boolean; now: boolean },
): LiveSources =>
  linked.before === linked.now
    ? now
    : {
        ...LiveSourceDefaults(linked.now),
        prep: now.prep,
        examples: now.examples,
      };

/** Whose words the CV has: what this employer received, or the base one. */
export type LiveCvKind = "sent" | "base";
/** What there is to use. A source with nothing behind it isn't offered. */
export interface LiveSourceFacts {
  /** Null while no CV is saved. */
  readonly cv: LiveCvKind | null;
  /** Earlier rounds that have a summary. */
  readonly rounds: number;
}

export interface LiveSourceBridge {
  /** Changes what the running call's next answers know. */
  setSources(input: LiveSourcesPatch): Promise<void>;
  /** What a call with this job, or without one, could use. */
  sourceFacts(jobId: number | null): Promise<LiveSourceFacts>;
}
