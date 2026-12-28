import {
  type LiveAnswerContext,
  type LiveSession,
  type LiveSources,
  LiveSourcesFor,
  type LiveSourcesPatch,
  type LiveStartSessionInputSchema,
} from "@nestor/contracts";
import type { LiveCv, LiveRoutes, LiveServices, ResolveJob } from "../ports";
import { sendsOwnSpeech } from "../settings/speech-consent";
import { speechVocabulary } from "../transcription/technical-terms";
import { CallCompaction } from "./call-compaction";
import {
  type Material,
  materialText,
  readMaterial,
  sourceFacts,
  type SourceOf,
} from "./call-sources";

type Job = Pick<ReturnType<ResolveJob>, "job" | "prep"> | undefined;
type Input = typeof LiveStartSessionInputSchema._output;
type Request = Omit<
  NonNullable<LiveAnswerContext["last"]>,
  | "posting"
  | "cv"
  | "projects"
  | "examples"
  | "prep"
  | "summaries"
  | "usedSummary"
>;

/** What was chosen before the call. A posting and earlier rounds need a job. */
const chosen = (input: Input, linked: boolean): LiveSources => ({
  posting: linked && input.includePosting,
  resume: input.includeResume,
  projects: input.includeProjects,
  prep: input.includePrep,
  examples: input.includeExamples,
  summaries: linked && input.includeSummaries,
});

const changed = (now: LiveAnswerContext, patch: LiveSourcesPatch) => ({
  ...now,
  posting: patch.posting ?? now.posting,
  resume: patch.resume ?? now.resume,
  projects: patch.projects ?? now.projects,
  prep: patch.prep ?? now.prep,
  examples: patch.examples ?? now.examples,
  summaries: patch.summaries ?? now.summaries,
});

/** What an answer really got, not only what was on. */
const counts = (material: Material) => ({
  posting: !!material.posting,
  cv: material.cv?.kind ?? null,
  projects: material.projects.length,
  examples: material.examples.length,
  prep: material.prep.length,
  summaries: material.summaries.length,
});

/** The job of the call and the CV that goes with it. */
function callSources(services: LiveServices) {
  const vocabulary = speechVocabulary();
  let notes = "";
  let from: SourceOf | undefined;
  let linked = false;
  let cv: LiveCv | null = null;
  const jobId = () => (linked ? from?.job.id : undefined);
  /** Read when it is chosen, not for each answer. One added since is found. */
  const readCv = () => (cv = services.readCv(jobId()));
  return {
    vocabulary,
    clear() {
      vocabulary.clear();
      notes = "";
      cv = null;
      from = undefined;
      linked = false;
    },
    select(chosen: LiveSources) {
      if (!from) return;
      const material = readMaterial(services, from, { ...chosen, cv });
      vocabulary.select([
        notes,
        material.posting,
        ...material.prep.flatMap(({ question, answer }) => [question, answer]),
        material.cv?.text ?? "",
        ...material.projects.map((project) => JSON.stringify(project)),
        ...material.examples.map((example) => example.body),
        ...material.summaries.map((round) => round.summary),
      ]);
    },
    use(sessionId: string, job: Job, context: string) {
      notes = context;
      linked = !!job;
      from = {
        job: job?.job ?? services.store.prepChat.ofCall(sessionId),
        posting: job?.prep.posting ?? "",
      };
      readCv();
    },
    readCv,
    facts: () => sourceFacts(services, linked ? from?.job : undefined, cv),
    material(sources: LiveSources) {
      if (!from) throw new Error("Start a call first.");
      if (sources.resume && !cv) readCv();
      return readMaterial(services, from, { ...sources, cv });
    },
  };
}

/** Keep the local vocabulary and the saved review choices in sync. */
function saveChoices(
  services: LiveServices,
  sources: ReturnType<typeof callSources>,
  publish: (context: LiveAnswerContext) => void,
) {
  return (context: LiveAnswerContext) => {
    sources.select(context);
    services.store.sources.save(context.sessionId, context);
    publish(context);
  };
}

/** What each answer is given besides the call. Only the choices and counts
 * leave main. The saved call never contains this snapshot. */
export function createAnswerContext(
  services: LiveServices,
  routes: LiveRoutes,
) {
  let compaction: CallCompaction | undefined;
  let snapshot: LiveAnswerContext | null = null;
  let interview = false;
  const sources = callSources(services);
  const includeSpeech = () =>
    sendsOwnSpeech(services.settings().ownSpeech, interview);
  function publish(context: LiveAnswerContext) {
    snapshot = context;
    services.emit({ type: "answer-context", context });
  }
  const choose = saveChoices(services, sources, publish);
  return {
    vocabulary: sources.vocabulary,
    current: () => snapshot,
    get compaction() {
      return compaction;
    },
    clear() {
      compaction?.pause(true);
      compaction = undefined;
      snapshot = null;
      sources.clear();
    },
    start(sessionId: string, input: Input, job?: Job) {
      interview = !!job || input.interview !== "general";
      compaction = new CallCompaction(
        sessionId,
        { services, routes },
        (status) => {
          if (snapshot?.sessionId === sessionId)
            publish({ ...snapshot, compaction: status });
        },
      );
      sources.use(sessionId, job, input.context);
      sources.vocabulary.restore(services.store.recentSpeechTerms());
      choose({
        sessionId,
        includeMySpeech: includeSpeech(),
        ...chosen(input, !!job),
        facts: sources.facts(),
      });
      compaction.configure(!includeSpeech());
    },
    /** From the next answer on. An empty patch only looks again at what there is. */
    setSources(patch: LiveSourcesPatch) {
      if (!snapshot) throw new Error("Start a call first.");
      sources.readCv();
      choose({ ...changed(snapshot, patch), facts: sources.facts() });
    },
    /** The running call got another job, or none. */
    link(session: LiveSession, job: Job, before: boolean) {
      if (!snapshot) return;
      interview = !!job || session.interview !== "general";
      sources.use(session.id, job, session.context);
      choose({
        ...snapshot,
        ...LiveSourcesFor(snapshot, { before, now: !!job }),
        facts: sources.facts(),
      });
      this.configure(session.turnCount);
    },
    configure(nextTurn: number) {
      if (!snapshot || !compaction) return;
      const includeMySpeech = includeSpeech();
      if (includeMySpeech !== snapshot.includeMySpeech)
        publish({ ...snapshot, includeMySpeech });
      compaction.configure(!includeMySpeech, nextTurn);
    },
    /** `summary` covers what the request leaves out; empty when nothing is. */
    forRequest(summary: string, request: Request) {
      if (!snapshot) throw new Error("Start a call first.");
      const material = sources.material(snapshot);
      const last = { ...request, usedSummary: !!summary, ...counts(material) };
      publish({ ...snapshot, facts: sources.facts(), last });
      return materialText(material, summary);
    },
  };
}
