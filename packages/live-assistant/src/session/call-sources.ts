import type {
  CandidateProject,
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
/** The projects in the Job Finder profile, as they are there now. */
export type ReadProjects = () => readonly CandidateProject[];

type Stories = LiveAssistantSettings["interviewTools"]["stories"];

const examplesFrom = (stories: Stories) =>
  stories.map(({ title, body }) => ({ title, body }));

/** Everything written about each project; what was left empty isn't named. */
export const projectsFrom = (projects: readonly CandidateProject[]) =>
  projects.map((project) =>
    Object.fromEntries(
      Object.entries(project).filter(
        ([name, value]) => name !== "id" && value?.length,
      ),
    ),
  );

/** About 10,000 tokens: far above what people usually write, and small beside a call. */
const ROOM = 40_000;

/** Whole ones only, in their order, for as long as there is room. */
function thatFit<T extends object>(all: readonly T[]) {
  let room = ROOM;
  return all.filter((one) => {
    const { length } = JSON.stringify(one);
    if (length > room) return false;
    room -= length;
    return true;
  });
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
  {
    store,
    settings,
    readProjects,
  }: Pick<LiveServices, "store" | "settings" | "readProjects">,
  { job, posting }: SourceOf,
  chosen: LiveSources & { cv: LiveCv | null },
) {
  return {
    posting: chosen.posting ? posting : "",
    cv: chosen.resume ? chosen.cv : null,
    projects: chosen.projects ? thatFit(projectsFrom(readProjects())) : [],
    examples: chosen.examples
      ? thatFit(examplesFrom(settings().interviewTools.stories))
      : [],
    summaries: chosen.summaries ? store.previousSummaries(job) : [],
    prep: chosen.prep ? store.prepChat.recent(job) : [],
  };
}

export const sourceFacts = (
  { store, readProjects }: Pick<LiveServices, "store" | "readProjects">,
  job: LiveJobLink | undefined,
  cv: LiveCv | null,
): LiveSourceFacts => ({
  cv: cv?.kind ?? null,
  projects: readProjects().length,
  rounds: job ? store.previousSummaries(job).length : 0,
});

const block = (label: string, values: readonly object[]) =>
  values.length ? label + ":\n" + JSON.stringify(values) : "";

/**
 * One block of reference material. What never changes in a call comes first
 * and what grows last, so the provider can reuse the most from its cache.
 */
export function materialText(material: Material, summary: string) {
  const { posting, cv, projects, examples, summaries, prep } = material;
  return [
    posting,
    cv?.text,
    block(
      "My own projects (first-hand facts about my work, written down by me; use one where it fits. Some may not be in the CV they have, so don't say they have read about them)",
      projects,
    ),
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
