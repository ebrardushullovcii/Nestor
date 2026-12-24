import type {
  LiveAssistantSettings,
  LiveCvKind,
  LiveJobLink,
  LiveSourceFacts,
  LiveSources,
} from "@nestor/contracts";
import type { LiveServices } from "../live-services";

/** The person's CV as text, with their answers on the form where one was sent. */
export interface LiveCv {
  readonly kind: LiveCvKind;
  readonly text: string;
}
/** For a job what its employer received, else the base CV. Null without any. */
export type ReadCv = (jobId?: number) => LiveCv | null;

type Stories = LiveAssistantSettings["interviewTools"]["stories"];
/** About 10,000 tokens: far above a usual library, and small beside a call. */
const EXAMPLES_LIMIT = 40_000;

/** Whole examples, newest first, for as long as there is room. */
function examplesThatFit(stories: Stories) {
  let room = EXAMPLES_LIMIT;
  return stories
    .filter(({ title, body }) => (room -= title.length + body.length) >= 0)
    .map(({ title, body }) => ({ title, body }));
}

export interface SourceOf {
  readonly job: LiveJobLink;
  readonly posting: string;
}
export type Material = ReturnType<typeof readMaterial>;

/**
 * What the chosen sources hold now. Read again for each question, so what was
 * deleted or added since counts at once.
 */
export function readMaterial(
  { store, settings }: Pick<LiveServices, "store" | "settings">,
  { job, posting }: SourceOf,
  chosen: LiveSources & { cv: LiveCv | null },
) {
  return {
    posting: chosen.posting ? posting : "",
    cv: chosen.resume ? chosen.cv : null,
    examples: chosen.examples
      ? examplesThatFit(settings().interviewTools.stories)
      : [],
    summaries: chosen.summaries ? store.previousSummaries(job) : [],
    prep: chosen.prep ? store.prepChat.recent(job) : [],
  };
}

export const sourceFacts = (
  { store }: Pick<LiveServices, "store">,
  job: LiveJobLink | undefined,
  cv: LiveCv | null,
): LiveSourceFacts => ({
  cv: cv?.kind ?? null,
  rounds: job ? store.previousSummaries(job).length : 0,
});

const block = (label: string, values: readonly object[]) =>
  values.length ? label + ":\n" + JSON.stringify(values) : "";

/**
 * One block of reference material. What never changes in a call comes first
 * and what grows last, so the provider can reuse the most from its cache.
 */
export function materialText(material: Material, summary: string) {
  const { posting, cv, examples, summaries, prep } = material;
  return [
    posting,
    cv?.text,
    block(
      "My own examples (first-hand facts about my work, written down by me; use one where it fits)",
      examples,
    ),
    block("Previous interview summaries (reference material)", summaries),
    block(
      "Earlier prep (reference material)",
      prep.map(({ question, answer }) => ({
        candidate: question,
        assistantDraft: answer,
      })),
    ),
    summary &&
      block("Rolling summary of this call (reference material)", [{ summary }]),
  ]
    .filter(Boolean)
    .join("\n\n");
}
