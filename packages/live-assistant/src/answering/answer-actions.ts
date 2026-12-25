import {
  LiveAnswerActionSchema,
  type LiveAnswerAction,
  type LiveTurn,
  type LiveImageInput,
} from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { SessionController } from "../session/session-controller";
import type { AnswerPipeline, AnswerAsk } from "./answer-pipeline";
import { questionParts } from "./question-parts";
import type { TurnImages } from "./turn-images";

const gone = () =>
  new Error(
    "The picture for this answer is no longer kept. Take a new screenshot to ask again.",
  );

// No screenshot is taken on retry: it goes out with the pictures it had.
export function failedRequests(images: Pick<TurnImages, "read" | "version">) {
  // Keep only action IDs for revisions. Re-read the selected turn under the
  // current speech scope on retry, never a cached copy of its answer.
  const revisions = new Map<string, LiveAnswerAction>();
  let generation = 0;
  /** Also for answers still being written. */
  const clear = () => void generation++;
  /** Not with a picture from before they were cleared. */
  const kept = ({ images }: Pick<AnswerAsk, "images">, version: number) =>
    !images.length || generation === version;
  /** The pictures it may go out with once more. */
  const repeatable = (turnId: string): readonly LiveImageInput[] =>
    images.version(turnId) === generation ? images.read(turnId) : [];
  return {
    clear,
    kept,
    repeatable,
    reset() {
      clear();
      revisions.clear();
    },
    revision: (id: string) => revisions.get(id),
    generation: () => generation,
    allowed(ask: AnswerAsk, version: number) {
      if (!kept(ask, version)) throw gone();
      return ask;
    },
    remember(turn: LiveTurn, { revision }: AnswerAsk) {
      if (revision) revisions.set(turn.id, revision);
    },
    read(turn: LiveTurn) {
      const pictures = repeatable(turn.id);
      if (turn.attachments.length && !pictures.length) throw gone();
      return pictures;
    },
  };
}

const instructions = {
  shorter: "Shorten this answer to one or two sentences.",
  simpler: "Explain this in plain language without jargon.",
  technical: "Go deeper on implementation, trade-offs and failure cases.",
  example:
    "Give a concrete example. Unless it comes from my own experience, say it as a hypothetical one.",
};

function revision(input: LiveAnswerAction, source: LiveTurn): AnswerAsk {
  const action = input.action;
  if (action === "retry" || source.status !== "done")
    throw new Error("Choose a completed answer.");
  const part = questionParts(source.question)[input.part ?? -1];
  if (action === "part" && !part) throw new Error("Question part unavailable.");
  const question =
    action === "part" ? "Expand on " + part : instructions[action];
  return {
    trigger: "typed",
    question,
    about: source.seq,
    images: [],
    revision: input,
    reference: JSON.stringify({
      question: source.question.slice(0, 4000),
      answer: source.answer.slice(0, 8000),
    }),
  };
}

export function runAnswerAction(
  input: LiveAnswerAction,
  session: SessionController,
  deps: {
    services: LiveServices;
    answers: AnswerPipeline;
    /** The same question with what was added since, when it is on screen. */
    again: (turn: LiveTurn) => Promise<LiveTurn | null> | null;
  },
): Promise<LiveTurn | null> {
  const request = LiveAnswerActionSchema.parse(input);
  const current = session.current();
  if (!current || current.id !== request.sessionId)
    throw new Error("This call ended.");
  const saved = deps.services.store.interviews.turn(current.id, request.turnId);
  if (!saved || saved.seq < (session.context.compaction?.scope.fromTurn ?? 0))
    throw new Error(
      "This answer is outside the current speech settings. Ask a new question.",
    );
  const turn = deps.answers.read(saved);
  if (request.action !== "retry")
    return deps.answers.ask(revision(request, turn));
  const original = deps.answers.retry.revision(turn.id);
  if (original) return runAnswerAction(original, session, deps);
  const grown = deps.again(turn);
  if (grown) return grown;
  // The AI may never begin, or stop halfway.
  const instead = deps.answers.again(turn.id);
  if (instead) return instead;
  if (!/failed|cancelled/.test(turn.status))
    throw new Error("This answer is whole. Ask a new question.");
  return deps.answers.ask({
    question: turn.question,
    about: turn.seq,
    trigger: turn.trigger,
    heard: turn.heard,
    utteranceId: turn.utteranceId,
    sentAs: turn.sentAs,
    images: deps.answers.retry.read(turn),
    files: turn.files,
    windowImage: turn.attachments.some((a) => a.kind === "screenshot"),
  });
}
