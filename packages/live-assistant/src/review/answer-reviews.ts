import type { LiveAnswerMessage, LiveAnswerModel } from "@nestor/ai-providers";
import {
  LiveSourceDefaults,
  type LiveCallReview,
  type LiveImageInput,
  type LiveSessionRecord,
} from "@nestor/contracts";
import type { LiveRoutes } from "../live-routes";
import type { LiveServices } from "../live-services";
import type { ResolveJob } from "../session/session-controller";
import { projectsFrom } from "../session/call-sources";
import { callRuns } from "./call-runs";
import { readCall, type CallPart } from "./call-parts";
import { reviewMessage, reviewPrompt, type ReviewFacts } from "./review-prompt";
import { readReviewReply, type ReviewReply } from "./review-reply";
import { lineOf, picturesIn, reviewRows, type ReviewRow } from "./review-rows";

const ANSWERS = 60;
const AGAIN =
  "That could not be read as JSON of the shape described. Return the whole review once more, as that one JSON object and nothing else.";

interface Ask {
  readonly model: LiveAnswerModel;
  readonly signal: AbortSignal;
  readonly sessionId: string;
}

async function askForReview(
  { model, signal, sessionId }: Ask,
  message: LiveAnswerMessage,
): Promise<ReviewReply> {
  const ask = (messages: LiveAnswerMessage[]) =>
    model.answer({
      conversationKey: "live-review:" + sessionId,
      signal,
      system: reviewPrompt,
      messages,
      onText: () => undefined,
    });
  const text = await ask([message]);
  const reply =
    readReviewReply(text) ??
    readReviewReply(
      await ask([
        message,
        { role: "assistant", text },
        { role: "user", text: AGAIN },
      ]),
    );
  if (!reply)
    throw new Error(
      "The AI’s review couldn’t be read. Try again, or choose another model.",
    );
  return reply;
}

function joined(before: ReviewReply | undefined, next: ReviewReply) {
  if (!before) return next;
  return {
    answers: [...before.answers, ...next.answers],
    practice: next.practice.length ? next.practice : before.practice,
    again: next.again || before.again,
    pictures: [...before.pictures, ...next.pictures],
  };
}

/** A job that is gone, or a CV that is missing, leaves its place empty. */
function attempt(read: () => string | false | null | undefined) {
  try {
    return read() || "";
  } catch {
    return "";
  }
}

const oneProject = (project: ReturnType<typeof projectsFrom>[number]) =>
  Object.entries(project)
    .map(([name, value]) => name + ": " + [value].flat().join(", "))
    .join("\n");

/** What a call from before the choices were kept could use. */
const before = (linked: boolean) => ({
  ...LiveSourceDefaults(linked),
  projects: false,
});

/** Only what the call itself was allowed to use. */
function factsFor(
  { settings, store, readCv, readProjects }: LiveServices,
  resolveJob: ResolveJob | undefined,
  { id, job }: LiveSessionRecord["session"],
): ReviewFacts {
  const use = store.sources.read(id) ?? before(!!job);
  const { stories } = settings().interviewTools;
  return {
    posting: attempt(
      () => use.posting && job && resolveJob?.(job.id, false).context,
    ),
    cv: attempt(() => use.resume && readCv(job?.id)?.text),
    projects: (use.projects ? projectsFrom(readProjects()) : [])
      .map(oneProject)
      .join("\n\n"),
    examples: (use.examples ? stories : [])
      .map(({ title, body }) => title + "\n" + body)
      .join("\n\n"),
    earlier: store.reviews
      .practiceBefore(id)
      .filter(({ practice }) => practice.length),
  };
}

const kindOf = (error: unknown) =>
  error instanceof Error && "kind" in error ? error.kind : undefined;

/** The whole review of one call, without its pictures when the model can't take them. */
async function review(
  ask: Ask,
  record: LiveSessionRecord,
  from: { facts: ReviewFacts; read: (id: string) => LiveImageInput | null },
): Promise<ReviewReply> {
  const { signal } = ask;
  const rows = reviewRows(record);
  let sent = false;
  const withPictures = (read: typeof from.read) =>
    readCall(ask, rows, async (part: CallPart<ReviewRow, ReviewReply>) => {
      const pictures = picturesIn(part.rows, read);
      sent ||= !!pictures.length;
      const attached = pictures.map(({ ref }) => ref);
      const next = await askForReview(ask, {
        role: "user",
        text: reviewMessage(record, from.facts, { ...part, attached }),
        images: pictures.map(({ image }) => image),
      });
      return joined(part.before, next);
    });
  try {
    return await withPictures(from.read);
  } catch (error) {
    const refused = ["picture", "too-long"].includes(String(kindOf(error)));
    if (signal.aborted || !sent || !refused) throw error;
    return withPictures(() => null);
  }
}

/** How the person answered in a finished call, question by question. */
export function createAnswerReviews(
  services: LiveServices,
  routes: LiveRoutes,
  resolveJob: ResolveJob | undefined,
) {
  const { store, pictures } = services;
  const runs = callRuns(services);
  async function write(record: LiveSessionRecord, signal: AbortSignal) {
    const model = routes.model("summary");
    if (!model)
      throw new Error(
        routes.status("summary").answer.detail ??
          "Set up an answer model first.",
      );
    const facts = factsFor(services, resolveJob, record.session);
    const reply = await review(
      { model, signal, sessionId: record.session.id },
      record,
      { facts, read: (id) => pictures?.read(id) ?? null },
    );
    const { practice, again } = reply;
    const answers = reply.answers
      .slice(0, ANSWERS)
      .map(({ line, ...answer }) => ({
        ...answer,
        lineId: lineOf(record, line),
      }));
    const saved: LiveCallReview = {
      answers,
      practice,
      again: facts.earlier.length ? again : "",
    };
    return { review: saved, shown: reply.pictures };
  }
  function describe(
    { pictures: sent = [] }: LiveSessionRecord,
    shown: ReviewReply["pictures"],
  ) {
    for (const { ref, shows } of shown) {
      const picture = sent[Number(/\d+/u.exec(ref)?.[0]) - 1];
      if (picture && !picture.shows) store.pictures.describe(picture.id, shows);
    }
  }
  return {
    /** The record with the review as it stands now. */
    shown(record: LiveSessionRecord): LiveSessionRecord {
      if (!runs.pending(record.session.id)) return record;
      const { answers = [], practice = [], again = "" } = record.review ?? {};
      const now = { error: null, pending: true };
      return { ...record, review: { answers, practice, again, ...now } };
    },
    start: (id: string) => {
      const record = store.readRecord(id);
      if (!record?.session.endedAt) throw new Error("Select a finished call.");
      if (!record.lines.some(({ speaker }) => speaker === "me"))
        throw new Error(
          "Your side of this call wasn’t recorded, so there are no answers to review.",
        );
      runs.start(id, {
        write: (signal) => write(record, signal),
        save({ review: next, shown }) {
          store.reviews.save(id, next);
          describe(record, shown);
        },
        failed: (reason) => store.reviews.save(id, null, reason),
      });
    },
    cancel: runs.cancel,
    /** What it was based on changed. Nothing to say without one. */
    outdated(id: string) {
      runs.cancel(id);
      if (store.reviews.read(id))
        store.reviews.save(
          id,
          null,
          "You changed who said something. Review the answers again.",
        );
    },
    shutdown: runs.shutdown,
  };
}
