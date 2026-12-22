import type { LiveTurn } from "@nestor/contracts";
import type { Utterance } from "../transcription/their-phrases";
import type { AnswerPipeline } from "./answer-pipeline";
import type { questionThread } from "./question-thread";
import type { Suggestions } from "./suggestions";
import type { visualQuestion } from "./visual-question";

interface FlowDeps {
  readonly answers: AnswerPipeline;
  readonly suggestions: Suggestions;
}

/** Answers what they said last, also while they are still talking. */
export function immediateAnswer(
  { answers, suggestions }: FlowDeps,
  {
    send,
    image,
    thread,
  }: {
    send: (input?: { id: string }) => Promise<LiveTurn>;
    image: ReturnType<typeof visualQuestion>;
    thread: ReturnType<typeof questionThread>;
  },
  context: {
    last: () => Utterance | null;
    consume(): void;
  },
) {
  /** Their words are an answer in the making, or on a card, already. */
  async function onScreen(open: Utterance | null) {
    const early = open && cardOf(open, thread);
    if (early) return send({ id: early });
    if (open) return null;
    const ready = await image.auto.now();
    if (ready) return ready;
    const waits = !thread.pending() && suggestions.waiting().length > 0;
    return waits ? send() : null;
  }
  return async (open: Utterance | null) => {
    const known = await onScreen(open);
    if (known) return known;
    const speech = thread.complete(
      open ?? thread.pendingSpeech() ?? context.last(),
    );
    if (!speech?.text.trim())
      throw new Error("Nothing to answer yet. Waiting for them to speak.");
    context.consume();
    const request = image.reserve();
    try {
      const ask = await image.forNow(
        {
          trigger: "answer_now",
          question: speech.text,
          heard: speech.text,
          utteranceId: speech.utteranceId,
          images: [],
        },
        speech,
        request.signal,
      );
      if (!request.current())
        throw new Error("Another question went out first.");
      return answers.ask(ask);
    } finally {
      request.release();
    }
  };
}

/** The card their open words are already on; one with other words is replaced. */
function cardOf(open: Utterance, thread: ReturnType<typeof questionThread>) {
  const early = thread.early();
  if (early?.speech.text === open.text) return early.card;
  thread.withdraw();
  return undefined;
}
