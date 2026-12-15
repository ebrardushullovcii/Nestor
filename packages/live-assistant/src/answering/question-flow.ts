import type { LiveSendSuggestionInput, LiveTurn } from "@nestor/contracts";
import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/utterance-grouper";
import type { AnswerPipeline } from "./answer-pipeline";
import type { Suggestions } from "./suggestions";

/** What becomes of their speech, per `questions.mode`, and the person's replies to it. */
interface QuestionFlow {
  /** Their utterance ended: answer it, offer it, or only remember it. */
  readonly finished: (utterance: Utterance) => void;
  /** Sends a suggestion (the newest without an id), as is or edited. */
  readonly send: (input: Partial<LiveSendSuggestionInput>) => Promise<LiveTurn>;
  readonly dismiss: (id?: string) => void;
  /** What they are saying now, else the newest suggestion, else what they last said. */
  readonly answerNow: (open: Utterance | null) => Promise<LiveTurn>;
  readonly reset: () => void;
}

interface FlowDeps {
  readonly answers: AnswerPipeline;
  readonly suggestions: Suggestions;
}

export function createQuestionFlow(
  services: LiveServices,
  deps: FlowDeps,
): QuestionFlow {
  let last: Utterance | null = null;

  const send: QuestionFlow["send"] = (input) => {
    const suggestion = deps.suggestions.take(input.id);
    if (!suggestion)
      return Promise.reject(new Error("There is no suggestion to send."));
    const question = input.question ?? suggestion.text;
    const sentAs = question === suggestion.text ? "as_is" : "edited";
    return deps.answers.ask({
      trigger: "suggestion",
      question,
      heard: suggestion.text,
      sentAs,
      images: [],
    });
  };

  return {
    finished(utterance) {
      last = utterance;
      const { mode } = services.settings().questions;
      if (mode === "suggest") deps.suggestions.add(utterance);
      if (mode !== "automatic") return;
      void deps.answers
        .ask({
          trigger: "detected_question",
          question: utterance.text,
          heard: utterance.text,
          images: [],
        })
        .catch(() => undefined);
    },
    send,
    dismiss: (id) => void deps.suggestions.take(id),
    answerNow(open) {
      if (!open && deps.suggestions.list().length > 0) return send({});
      last = open ?? last;
      return deps.answers.ask({
        trigger: "answer_now",
        question: last?.text ?? "",
        heard: last?.text ?? null,
        images: [],
      });
    },
    reset() {
      last = null;
      deps.suggestions.clear();
    },
  };
}
