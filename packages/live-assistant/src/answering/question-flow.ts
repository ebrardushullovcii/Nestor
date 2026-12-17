import type { LiveSendSuggestionInput, LiveTurn } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { LiveRoutes } from "../live-routes";
import type { Utterance } from "../transcription/utterance-grouper";
import type { AnswerAsk, AnswerPipeline } from "./answer-pipeline";
import type { Suggestions } from "./suggestions";
import { visualQuestion } from "./visual-question";
import { questionThread } from "./question-thread";

interface FlowDeps {
  readonly answers: AnswerPipeline;
  readonly suggestions: Suggestions;
  readonly routes: LiveRoutes;
  readonly sessionId: () => string;
}

export function createQuestionFlow(services: LiveServices, deps: FlowDeps) {
  const { suggestions } = deps;
  let last: Utterance | null = null;
  const image = visualQuestion(
    services,
    { ...deps, vision: () => deps.routes.model("vision") },
    {
      clear(id) {
        if (last?.utteranceId === id) last = null;
      },
      restore: (id) => thread.defer(id),
    },
  );
  const { interrupt, offer } = image;
  const thread = questionThread(services, {
    offer,
    busy: image.busy,
    model: () => deps.routes.model("compaction"),
    sessionId: deps.sessionId,
  });
  const send = suggestionSender(deps, image, thread);
  function pause(keepManualQuestion = false) {
    interrupt();
    thread.reset();
    if (!keepManualQuestion) last = null;
  }
  return {
    finished: (speech: Utterance) => {
      image.defer();
      last = speech;
      if (services.settings().questions.mode !== "manual") thread.queue(speech);
    },
    send,
    ...deferAutomation(image, thread),
    answerNow: immediateAnswer(deps, send, {
      pending: thread.pending,
      speech: (open) => thread.complete(open ?? thread.pendingSpeech() ?? last),
      consume() {
        interrupt();
        thread.invalidate();
        last = null;
      },
    }),
    reserve: () => {
      thread.invalidate();
      return image.reserve();
    },
    attach: image.attach,
    interrupt: () => {
      interrupt();
      thread.invalidate();
    },
    pause,
    recentQuestion: () => recentQuestion(services, suggestions, last),
    pendingQuestion: thread.pending,
    dismiss: (id?: string) => {
      const removed = suggestions.take(id);
      if (!removed) return;
      image.cancelCard(removed.id);
      thread.dismiss(removed.id);
      if (removed.utteranceId === last?.utteranceId) last = null;
    },
    changeMode(mode: string) {
      const pending =
        thread.complete(thread.pendingSpeech() ?? null) ??
        groupedSpeech(last, suggestions);
      pause();
      suggestions.clear();
      if (mode === "manual") last = pending;
      return last?.text ?? "";
    },
    reset() {
      image.composing(false);
      pause();
      suggestions.clear();
    },
  };
}
// Preserve speech for review while invalidating any old image request.
function deferAutomation(
  image: ReturnType<typeof visualQuestion>,
  thread: ReturnType<typeof questionThread>,
) {
  function hold() {
    image.defer();
    thread.defer();
  }
  return {
    speechStarted: hold,
    sourceChanged() {
      hold();
      image.interrupt();
    },
    drafting(value: boolean) {
      image.composing(value);
      if (value) hold();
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
      if (suggestion.includeWindow) {
        ask = await image.withWindow(ask, request);
        if (!request.current())
          throw new Error("Question changed. No image sent.");
      }
      // A continuation can replace the visible card during capture. Send
      // the original edit and leave the new text available for review.
      return answers.ask(ask, () => {
        if (suggestions.find(suggestion.id) !== suggestion) return;
        suggestions.take(suggestion.id);
        thread.sent(suggestion.id);
        image.clear(suggestion.utteranceId);
      });
    } finally {
      request.release();
    }
  };
}

function immediateAnswer(
  { answers, suggestions }: FlowDeps,
  send: ReturnType<typeof suggestionSender>,
  context: {
    pending: () => string;
    speech: (open: Utterance | null) => Utterance | null;
    consume(): void;
  },
) {
  return (open: Utterance | null) => {
    if (!open && !context.pending() && suggestions.list().length) return send();
    const speech = context.speech(open);
    if (!speech?.text.trim())
      return Promise.reject(
        new Error("Waiting for a new interviewer question."),
      );
    context.consume();
    return answers.ask({
      trigger: "answer_now",
      question: speech.text,
      heard: speech.text,
      utteranceId: speech.utteranceId,
      images: [],
    });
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
