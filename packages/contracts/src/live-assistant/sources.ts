import { z } from "zod";

/** What live answers know besides the call itself, each on or off. */
export const LiveSourcesSchema = z.object({
  posting: z.boolean(),
  /** What the employer received, else the base CV. Also without a job. */
  resume: z.boolean(),
  /** "My projects", from the Job Finder profile. Also without a job. */
  projects: z.boolean(),
  prep: z.boolean(),
  /** "My examples". */
  examples: z.boolean(),
  /** Summaries of earlier rounds for the same job. */
  summaries: z.boolean(),
  /** What was chosen while there was a job, for when one is linked again. */
  withJob: z
    .object({
      posting: z.boolean(),
      resume: z.boolean(),
      /** Not there when it was saved before this could be chosen. */
      projects: z.boolean().default(true),
      summaries: z.boolean(),
    })
    .optional(),
});
export type LiveSources = z.infer<typeof LiveSourcesSchema>;

export const LiveSourcesPatchSchema = LiveSourcesSchema.partial();
export type LiveSourcesPatch = z.infer<typeof LiveSourcesPatchSchema>;

/** What is on until the person says otherwise, before a call and when a job is linked in one. */
export const LiveSourceDefaults = (linked: boolean): LiveSources => ({
  posting: linked,
  resume: linked,
  projects: linked,
  prep: true,
  examples: false,
  summaries: linked,
});

/** When the job changes. What the person chose stays, also when they remove a job and link one again. */
export function LiveSourcesFor(
  now: LiveSources,
  linked: { before: boolean; now: boolean },
): LiveSources {
  if (linked.before === linked.now) return now;
  const { prep, examples, withJob } = now;
  const kept = { ...LiveSourceDefaults(linked.now), prep, examples };
  if (linked.now) return { ...kept, ...withJob };
  const { posting, resume, projects, summaries } = now;
  return { ...kept, withJob: { posting, resume, projects, summaries } };
}

/** Whose words the CV has: what this employer received, or the base one. */
export type LiveCvKind = "sent" | "base";
/** What there is to use. A source with nothing behind it isn't offered. */
export interface LiveSourceFacts {
  /** Null while no CV is saved. */
  readonly cv: LiveCvKind | null;
  /** How many the Job Finder profile has. */
  readonly projects: number;
  /** Earlier rounds that have a summary. */
  readonly rounds: number;
}

export interface LiveSourceBridge {
  /** Changes what the running call's next answers know. */
  setSources(input: LiveSourcesPatch): Promise<void>;
  /** What a call with this job, or without one, could use. */
  sourceFacts(jobId: number | null): Promise<LiveSourceFacts>;
}
