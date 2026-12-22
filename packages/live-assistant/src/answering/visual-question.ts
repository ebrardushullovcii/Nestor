import { closingInvitation } from "./question-parts";
import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/their-phrases";
import type { AnswerAsk, AnswerPipeline } from "./answer-pipeline";
import { autoAnswer } from "./auto-answer";
import { reportCapture } from "./capture-problem";
import { capturePriority } from "./capture-priority";
import { cardPictures } from "./card-pictures";
import { localIntent } from "./question-intent";
import {
  questionPictures,
  withPictures,
  type Pictures,
} from "./question-pictures";
import type { Question } from "./question-topics";
import type { Suggestions } from "./suggestions";

/** Spoken and on-screen questions follow one answer mode; only the picture differs. */
export function visualQuestion(
  services: LiveServices,
  {
    answers,
    suggestions,
  }: { answers: AnswerPipeline; suggestions: Suggestions },
  asked: (card: string) => void,
) {
  const priority = capturePriority();
  const pictures = questionPictures(services);
  const cards = cardPictures(services, suggestions, pictures);
  function report({ problem }: Pictures, question: string) {
    if (problem) reportCapture(services, problem, { question, sent: true });
  }
  /** A waiting question, updated in place when they add to it. */
  function card(q: Question, replace?: string) {
    const id = suggestions.add(q, cardFlags(services, q.text), replace);
    if (q.visual && pictures.enabled()) cards.add(id, q);
    return id;
  }
  const auto = autoAnswer(services, {
    answers,
    pictures,
    toCard: (question) => asked(card(question)),
  });
  return {
    ...priority,
    interrupt() {
      priority.interrupt();
      auto.giveUp();
    },
    auto,
    card,
    /** They went on, and it was no question after all. */
    withdraw(id: string) {
      priority.cancelCard(id);
      suggestions.take(id);
    },
    cards,
    canLook: pictures.available,
    /** A picture for a question that is already waiting. */
    attach(id: string, q: Question) {
      if (suggestions.find(id)?.text === q.text) cards.add(id, q);
    },
    /** The person is typing or sending, so nothing else answers by itself. */
    automatic: () =>
      services.settings().questions.mode === "automatic" && !priority.busy(),
    heard: (speech: Utterance) => pictures.heard(speech),
    /** Never holds the question back: without a picture it goes out as text. */
    async forCard(ask: AnswerAsk, id: string) {
      const known = suggestions.find(id)?.picture?.state;
      const found = await cards.forSend(id);
      // They saw why on the card when it was already missing.
      if (found && known === "taking") report(found, ask.question);
      return withPictures(ask, found);
    },
    /** Answer now, in every mode, sees the screen they are talking about. */
    async forNow(ask: AnswerAsk, speech: Utterance, signal: AbortSignal) {
      const { visual, scope } = localIntent(
        null,
        speech,
        !!services.meeting?.sharing(),
      );
      if (!visual || !pictures.enabled()) return ask;
      const found = await pictures.take({ ...speech, scope }, signal);
      report(found, ask.question);
      return withPictures(ask, found);
    },
  };
}

const cardFlags = (services: LiveServices, text: string) =>
  services.settings().interviewTools.closingQuestions && closingInvitation(text)
    ? { closing: true }
    : {};
