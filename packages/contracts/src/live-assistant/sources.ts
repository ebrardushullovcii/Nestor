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
