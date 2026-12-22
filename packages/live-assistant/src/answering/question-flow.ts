import type { LiveSendSuggestionInput, LiveTurn } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { LiveRoutes } from "../live-routes";
import type { OwnSpeech } from "../transcription/own-speech";
import type { Utterance } from "../transcription/their-phrases";
import type { AnswerAsk, AnswerPipeline } from "./answer-pipeline";
import type { Suggestions } from "./suggestions";
import { visualQuestion } from "./visual-question";
import { questionThread } from "./question-thread";
import { immediateAnswer } from "./answer-now";

interface FlowDeps {
  readonly answers: AnswerPipeline;
  readonly suggestions: Suggestions;
  readonly routes: LiveRoutes;
  readonly own: OwnSpeech;
  /** What they are saying is on a card now. */
  readonly onEarly: () => void;
  readonly sessionId: () => string;
}

export function createQuestionFlow(services: LiveServices, deps: FlowDeps) {
  const { suggestions } = deps;
  let last: Utterance | null = null;
  /** Dismissed words go along with nothing, but Answer now may still ask them. */
  let dismissed: string | undefined;
  const newest = () => thread.early()?.speech ?? last;
  const recent = () => (newest()?.utteranceId === dismissed ? null : newest());
  const image = visualQuestion(services, deps, (card) => thread.asked(card));
  const thread = questionThread(services, {
    image,
    own: deps.own,
    model: () => deps.routes.model("compaction"),
    sessionId: deps.sessionId,
    onEarly: deps.onEarly,
  });
  const send = suggestionSender(deps, image, thread);
  const listening = () => services.settings().questions.mode !== "manual";
  const stop = () => {
    image.interrupt();
    thread.invalidate();
  };
  function clear() {
    pause();
    suggestions.clear();
    image.cards.clear();
  }
  function dismiss(id?: string) {
    const removed = suggestions.take(id);
    if (!removed) return;
    image.cancelCard(removed.id);
    thread.dismiss(removed.id);
    dismissed = removed.utteranceId;
  }
  function pause(keepManualQuestion = false) {
    thread.reset();
    image.interrupt();
    if (!keepManualQuestion) last = null;
  }
  const context = {
    last: () => last,
    consume() {
      stop();
      last = null;
    },
  };
  return {
    speaking: thread.speaking,
    settled: (speech: Utterance) =>
      listening() ? thread.settled(speech) : undefined,
    finished: (speech: Utterance) => {
      last = speech;
      if (listening()) thread.finished(speech);
      else image.heard(speech);
    },
    send,
    ...automation(services, image, deps),
    answerNow: immediateAnswer(deps, { send, image, thread }, context),
    reserve: () => {
      thread.invalidate();
      return image.reserve();
    },
    interrupt: stop,
    pause,
    recentQuestion: () => recentQuestion(services, suggestions, recent()),
    pendingQuestion: thread.pending,
    dismiss,
    changeMode(mode: string) {
      const pending =
        thread.complete(thread.pendingSpeech() ?? null) ??
        groupedSpeech(recent(), suggestions);
      clear();
      if (mode === "manual") last = pending;
      return last?.text ?? "";
    },
    reset() {
      image.composing(false);
      clear();
    },
  };
}
function automation(
  services: LiveServices,
  image: ReturnType<typeof visualQuestion>,
  { own, suggestions }: FlowDeps,
) {
  return {
    /** The person talks themselves, maybe answering what still waits. */
    answering: (line: { text: string; startedAt: string }) => {
      own.hear(line);
      suggestions.answering();
    },
    /** The meeting came back, was replaced or is gone. */
    sourceChanged() {
      if (!services.meeting?.selected()) image.interrupt();
      image.cards.refresh();
    },
    picturesOff: image.cards.clear,
    changePicture: image.cards.change,
    cardImages: image.cards.read,
    drafting(value: boolean) {
      image.composing(value);
      if (value) image.auto.giveUp();
    },
  };
}
function suggestionSender(
  { answers, suggestions }: FlowDeps,
  image: ReturnType<typeof visualQuestion>,
  thread: ReturnType<typeof questionThread>,
) {
  return async function send(
    input: Partial<LiveSendSuggestionInput> = {},
  ): Promise<LiveTurn> {
    const suggestion = suggestions.find(input.id);
    if (!suggestion) throw new Error("There is no suggestion to send.");
    const question = input.question ?? suggestion.text;
    let ask: AnswerAsk = {
      trigger: "suggestion",
      question,
      utteranceId: suggestion.utteranceId,
      heard: suggestion.text,
      sentAs: question === suggestion.text ? "as_is" : "edited",
      images: [],
    };
    thread.invalidate();
    const request = image.reserve(suggestion.id);
    try {
      if (suggestion.picture) {
        ask = await image.forCard(ask, suggestion.id);
        if (!request.current())
          throw new Error("Another question went out first.");
      }
      // A continuation can replace the visible card during capture. Send
      // the original edit and leave the new text available for review.
      return answers.ask(ask, () => {
        const now = suggestions.find(suggestion.id);
        if (!now || now.text !== suggestion.text) return;
        suggestions.take(suggestion.id);
        suggestions.passBefore(suggestion);
        thread.sent(suggestion.id);
      });
    } finally {
      request.release();
    }
  };
}

function recentQuestion(
  services: LiveServices,
  suggestions: Suggestions,
  last: Utterance | null,
) {
  if (!last || services.clock() - Date.parse(last.heardAt) > 20000) return "";
  return groupedSpeech(last, suggestions)?.text ?? "";
}

// A follow-up replaces the card text while the transcript keeps each fragment.
function groupedSpeech(last: Utterance | null, suggestions: Suggestions) {
  const newest = suggestions.find();
  return last && newest?.utteranceId === last.utteranceId
    ? { ...last, text: newest.text }
    : last;
}
