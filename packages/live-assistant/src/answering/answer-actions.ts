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

// Only the latest failed vision request is repeatable. No screenshot is
// taken on retry and the image payload never enters history or the renderer.
export function failedRequests() {
  // Keep only action IDs for revisions. Re-read the selected turn under the
  // current speech scope on retry, never a cached copy of its answer.
  const revisions = new Map<string, LiveAnswerAction>();
  let generation = 0;
  let saved: { id: string; images: readonly LiveImageInput[] } | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  function clear() {
    generation++;
    clearTimeout(timeout);
    saved = undefined;
  }
  return {
    clear,
    reset() {
      clear();
      revisions.clear();
    },
    revision: (id: string) => revisions.get(id),
    generation: () => generation,
    remember(turn: LiveTurn, ask: AnswerAsk, version: number) {
      if (turn.status !== "failed") return;
      if (ask.revision) revisions.set(turn.id, ask.revision);
      const { images } = ask;
      if (
        generation !== version ||
        !images.length ||
        images.reduce((n, i) => n + i.bytes.byteLength, 0) > 12 * 1024 * 1024
      )
        return;
      saved = { id: turn.id, images };
      timeout = setTimeout(clear, 90000);
    },
    read(turn: LiveTurn) {
      if (!turn.attachments.length) return [];
      if (saved?.id !== turn.id)
        throw new Error(
          "The original image expired. Attach it again or take a new screenshot.",
        );
      return saved.images;
    },
  };
}

const instructions = {
  shorter: "Shorten this answer to one or two sentences.",
  simpler: "Explain this in plain language without jargon.",
  technical: "Go deeper on implementation, trade-offs and failure cases.",
  example:
    "Give a concrete example. Label it hypothetical unless grounded in my supplied experience.",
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
    interrupt: () => void;
  },
): Promise<LiveTurn> {
  const request = LiveAnswerActionSchema.parse(input);
  const current = session.current();
  if (!current || current.id !== request.sessionId)
    throw new Error("This call ended.");
  if (deps.answers.streaming())
    throw new Error("Wait for the current answer to finish.");
  const turn = deps.services.store.interviews.turn(current.id, request.turnId);
  if (!turn || turn.seq < (session.context.compaction?.scope.fromTurn ?? 0))
    throw new Error(
      "This answer is outside the current speech settings. Ask a new question.",
    );
  if (request.action !== "retry")
    return deps.answers.ask(revision(request, turn), deps.interrupt);
  if (turn.status !== "failed")
    throw new Error("Only failed answers can be retried.");
  const original = deps.answers.retry.revision(turn.id);
  if (original) return runAnswerAction(original, session, deps);
  return deps.answers.ask(
    {
      question: turn.question,
      trigger: turn.trigger,
      heard: turn.heard,
      utteranceId: turn.utteranceId,
      sentAs: turn.sentAs,
      images: deps.answers.retry.read(turn),
      windowImage: turn.attachments.some((a) => a.kind === "screenshot"),
    },
    deps.interrupt,
  );
}
