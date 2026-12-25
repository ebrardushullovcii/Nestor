import type { LiveSuggestion } from "@nestor/contracts";
import { closingInvitation } from "./question-parts";
import type { LiveServices } from "../live-services";
import type { Utterance } from "../transcription/their-phrases";
import type { AnswerAsk, AnswerPipeline } from "./answer-pipeline";
import { autoAnswer } from "./auto-answer";
import { capturePriority } from "./capture-priority";
import { cardPictures } from "./card-pictures";
import type { ComingAnswers } from "./coming-answers";
import { localIntent } from "./question-intent";
import { questionPictures, withPictures } from "./question-pictures";
import type { CurrentQuestion } from "./current-question";
import type { Question } from "./topic-list";
import type { Suggestions } from "./suggestions";

/** Waiting in front, or among those the call left behind. */
type Place = Pick<LiveSuggestion, "passed" | "skipped">;

/** Spoken and on-screen questions follow one answer mode; only the picture differs. */
export function visualQuestion(
  services: LiveServices,
  {
    answers,
    suggestions,
    awake,
    coming,
  }: {
    answers: AnswerPipeline;
    suggestions: Suggestions;
    awake: () => boolean;
    coming: ComingAnswers;
  },
  on: {
    /** The automatic answer became a card. */
    readonly toCard: (question: Question, card: string) => void;
    /** Its answer is on screen. */
    readonly shown: (question: Question) => void;
  },
) {
  const priority = capturePriority();
  const pictures = questionPictures(services, awake);
  const mode = () => services.settings().questions.mode;
  const cards = cardPictures(services, suggestions, pictures);
  /** A waiting question, updated in place when they add to it. */
  function card(q: Question, replace?: string, place: Place = {}) {
    const flags = { ...place, ...cardFlags(services, q.text) };
    const id = suggestions.add(q, flags, replace);
    if (q.visual && pictures.enabled()) cards.add(id, q);
    return id;
  }
  /** The AI says nothing to it. A quiet line shows that, for when the person thinks otherwise. */
  function skipped(q: Question) {
    if (!suggestions.overtaken(q))
      card(q, undefined, { passed: true, skipped: true });
  }
  /** Not while a picture the person asked for is on its way. Typing changes nothing. */
  const automatic = () => mode() === "automatic" && awake() && !priority.busy();
  const auto = autoAnswer(services, {
    answers,
    coming,
    pictures,
    awake,
    automatic,
    shown: on.shown,
    skipped,
    toCard: (question) => on.toCard(question, card(question)),
  });
  return {
    ...priority,
    /** Its picture can't be taken any more; the person decides. */
    sourceGone() {
      if (auto.waiting()?.visual) auto.giveUp();
    },
    auto,
    card,
    skipped,
    /** They went on, and it was no question after all. */
    withdraw(id: string) {
      priority.cancelCard(id);
      suggestions.take(id);
    },
    cards,
    canLook: pictures.available,
    /** A picture for a question that is already waiting. */
    attach(id: string, q: Question) {
      const same = suggestions.find(id)?.text === q.text;
      if (same && pictures.enabled()) cards.add(id, q);
    },
    automatic,
    heard: (speech: Utterance) => pictures.heard(speech),
    /** Never holds the question back: without a picture it goes out as text. */
    async forCard(ask: AnswerAsk, id: string) {
      return withPictures(ask, await cards.forSend(id));
    },
    /** Answer now, in every mode, sees the screen they are talking about. */
    async forNow(ask: AnswerAsk, now: CurrentQuestion, signal: AbortSignal) {
      const { speech, visual } = now;
      const cue = localIntent(null, speech, !!services.meeting?.sharing());
      if (!(visual || cue.visual) || !pictures.enabled()) return ask;
      const scope = now.scope ?? cue.scope;
      return withPictures(
        ask,
        await pictures.take({ ...speech, scope }, signal, "press"),
      );
    },
  };
}

const cardFlags = (services: LiveServices, text: string) =>
  services.settings().interviewTools.closingQuestions && closingInvitation(text)
    ? { closing: true }
    : {};
