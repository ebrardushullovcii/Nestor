import type {
  LiveAnswerContext,
  LiveSession,
  LiveSourcesPatch,
  LiveStartSessionInputSchema,
} from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { LiveRoutes } from "../live-routes";
import { CallCompaction } from "./call-compaction";
import type { ResolveJob } from "./session-controller";
import { sendsOwnSpeech } from "../settings/speech-consent";

function memory(label: string, values: readonly object[]) {
  return values.length
    ? label + " (reference material):\n" + JSON.stringify(values)
    : "";
}

type Job = ReturnType<ResolveJob> | undefined;
type Includes = Pick<
  typeof LiveStartSessionInputSchema._output,
  | "includePosting"
  | "includeResume"
  | "includePrep"
  | "includeExamples"
  | "includeSummaries"
>;
/** What answers get of a job unless the person chooses otherwise. */
const POSTING: Includes = {
  includePosting: true,
  includeResume: false,
  includePrep: false,
  includeExamples: false,
  includeSummaries: false,
};
/** Prep for this very call always counts; prep for a job is a choice. */
const included = (job: Job, input: Includes, ownPrep: boolean) => ({
  posting: !!job && input.includePosting,
  resume: !!job && input.includeResume,
  prep: job ? input.includePrep : ownPrep,
  examples: input.includeExamples,
  summaries: !!job && input.includeSummaries,
});

/** Re-read optional history on each ask so deletions apply immediately. Only
 * selections and counts leave main. The saved call never contains this snapshot. */
export function createAnswerContext(
  services: LiveServices,
  routes: LiveRoutes,
) {
  let compaction: CallCompaction | undefined;
  let snapshot: LiveAnswerContext | null = null;
  let interview = false;
  const includeSpeech = () =>
    sendsOwnSpeech(services.settings().ownSpeech, interview);
  let linked: Source | undefined;
  function use(sessionId: string, job: Job, input: Includes) {
    const { prepChat } = services.store;
    linked = job ?? { job: prepChat.ofCall(sessionId) };
    return included(job, input, prepChat.recent(linked.job).length > 0);
  }
  function publish(context: LiveAnswerContext) {
    snapshot = context;
    services.emit({ type: "answer-context", context });
  }
  return {
    current: () => snapshot,
    get compaction() {
      return compaction;
    },
    clear() {
      compaction?.pause(true);
      compaction = undefined;
      snapshot = null;
      linked = undefined;
    },
    start(
      sessionId: string,
      input: typeof LiveStartSessionInputSchema._output,
      job?: Job,
    ) {
      interview = !!job || input.interview !== "general";
      compaction = new CallCompaction(
        sessionId,
        { services, routes },
        (status) => {
          if (snapshot?.sessionId === sessionId)
            publish({ ...snapshot, compaction: status });
        },
      );
      publish({
        sessionId,
        includeMySpeech: includeSpeech(),
        ...use(sessionId, job, input),
      });
      compaction.configure(!includeSpeech());
    },
    setSources(patch: LiveSourcesPatch) {
      if (!snapshot) throw new Error("Start a call first.");
      publish({
        ...snapshot,
        posting: patch.posting ?? snapshot.posting,
        resume: patch.resume ?? snapshot.resume,
        prep: patch.prep ?? snapshot.prep,
        examples: patch.examples ?? snapshot.examples,
        summaries: patch.summaries ?? snapshot.summaries,
      });
    },
    /** The running call got another job, or none. */
    link(session: LiveSession, job: Job) {
      if (!snapshot) return;
      interview = !!job || session.interview !== "general";
      publish({ ...snapshot, ...use(session.id, job, POSTING) });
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
      const source = jobMemory(services.store, linked, snapshot);
      const last = {
        ...request,
        usedSummary: !!summary,
        prep: source.prep.length,
        summaries: source.summaries.length,
      };
      publish({ ...snapshot, last });
      return combinedContext({ ...source, summary });
    },
  };
}

type Store = LiveServices["store"];
type Source = Pick<ReturnType<ResolveJob>, "job"> & { context?: string };
function combinedContext({
  posting,
  prep,
  summaries,
  summary,
}: {
  posting: string | undefined;
  prep: ReturnType<Store["prepChat"]["recent"]>;
  summaries: ReturnType<Store["previousSummaries"]>;
  summary: string | undefined;
}) {
  return [
    posting,
    memory(
      "Earlier prep",
      prep.map(({ question, answer }) => ({
        candidate: question,
        assistantDraft: answer,
      })),
    ),
    memory("Previous interview summaries", summaries),
    summary && memory("Rolling summary of this call", [{ summary }]),
  ]
    .filter(Boolean)
    .join("\n\n");
}

type Request = Omit<
  NonNullable<LiveAnswerContext["last"]>,
  "prep" | "summaries" | "usedSummary"
>;
function jobMemory(
  store: Store,
  linked: Source | undefined,
  snapshot: LiveAnswerContext,
) {
  const prep = linked && snapshot.prep ? store.prepChat.recent(linked.job) : [];
  const summaries =
    linked && snapshot.summaries ? store.previousSummaries(linked.job) : [];

  return { posting: linked?.context, prep, summaries };
}
