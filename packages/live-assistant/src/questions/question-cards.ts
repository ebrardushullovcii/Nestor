import type {
  LiveSuggestion,
  LiveSuggestionPicture,
  LiveSuggestionPictureInput,
} from "@nestor/contracts";
import type { AnswerPipeline } from "../answers/answer-pipeline";
import type { ComingAnswers } from "../answers/coming-answers";
import { closingInvitation, localIntent } from "../language/question-intent";
import type { Question, Utterance } from "../language/speech";
import {
  inTime,
  PAUSED,
  type Pictures,
  questionPictures,
  type QuestionPictures,
} from "../pictures/question-pictures";
import type { LiveServices } from "../ports";
import { type AnswerAsk, withPictures } from "../prompt/answer-request";
import { isLate } from "../timing";
import { autoAnswer } from "./auto-answer";
import type { CurrentQuestion } from "./current-question";
import type { Suggestions } from "./suggestions";

/** Waiting in front, or among those the call left behind. */
type Place = Pick<LiveSuggestion, "passed" | "skipped">;

/** Spoken and on-screen questions follow one answer mode; only the picture differs. */
export function questionCards(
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
    pictures: cards,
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

type Card = {
  readonly question: Question;
  readonly controller: AbortController;
  /** Reads the pictures from a window. */
  readonly id: string;
  readonly since: number;
  readonly taken: Promise<Pictures>;
  found?: Pictures;
};
/** For the card itself, or as the person chose. */
type By = "card" | "chosen" | "whole-tab";
const lacks = ({ found }: Card) => !!found && !found.images.length;
const onCard = (found: Pictures, id: string): LiveSuggestionPicture =>
  found.images.length
    ? { state: "ready", id }
    : {
        state: "missing",
        ...(found.problem ?? { message: "No picture was taken." }),
      };

/** The picture each waiting question would send. */
function cardPictures(
  services: LiveServices,
  suggestions: Suggestions,
  pictures: QuestionPictures,
) {
  const cards = new Map<string, Card>();
  const removed = new Set<string>();
  function drop(card: string) {
    cards.get(card)?.controller.abort();
    cards.delete(card);
  }
  // Sent, dismissed and pushed-out questions take their pictures with them.
  function prune() {
    for (const card of cards.keys()) if (!suggestions.find(card)) drop(card);
    for (const card of removed)
      if (!suggestions.find(card)) removed.delete(card);
  }
  function add(card: string, question: Question, by: By = "card") {
    // A delayed model verdict can arrive after the screen has changed.
    if (by === "card" && isLate(services, question)) return;
    prune();
    if (removed.has(card)) return;
    drop(card);
    const controller = new AbortController();
    const taken =
      by === "whole-tab"
        ? pictures.wholeTab()
        : pictures.take(question, controller.signal, by);
    const since = services.clock();
    const id = services.newId();
    const entry: Card = { question, controller, since, taken, id };
    cards.set(card, entry);
    suggestions.picture(card, { state: "taking" });
    void taken.then(
      (found) => {
        if (cards.get(card) !== entry) return;
        entry.found = found;
        suggestions.picture(card, onCard(found, id));
      },
      () => undefined,
    );
  }
  function remove(card: string) {
    removed.add(card);
    drop(card);
    suggestions.picture(card);
  }
  return {
    add,
    read: (id: string) =>
      [...cards.values()].find((entry) => entry.id === id)?.found?.images ?? [],
    change: ({ id, action }: LiveSuggestionPictureInput) => {
      const entry = cards.get(id);
      if (!entry) return;
      if (action === "remove") remove(id);
      else add(id, entry.question, action === "whole-tab" ? action : "chosen");
    },
    /** What to send with a card, or null when it needs no picture. */
    forSend: async (card: string): Promise<Pictures | null> => {
      const entry = cards.get(card);
      if (!entry) return null;
      const found = entry.found ?? (await inTime(entry, services.clock()));
      // Removal, replacement or disabling pictures can race a pending send.
      if (cards.get(card) !== entry || !pictures.enabled()) return null;
      return found.problem === PAUSED
        ? pictures.take(entry.question, entry.controller.signal, "press")
        : found;
    },
    /** The meeting came back, changed or was disconnected, or a Pause is over. */
    refresh() {
      prune();
      const connected = !!services.meeting?.selected();
      // None of a meeting that was closed is sent any more.
      if (!connected) pictures.clear();
      for (const [card, entry] of [...cards]) {
        // For an older question the meeting shows something else by now.
        const missing = lacks(entry) && !suggestions.find(card)?.passed;
        if (!connected || missing) add(card, entry.question);
      }
    },
    clear: () => {
      for (const card of cards.keys()) remove(card);
      removed.clear();
      pictures.clear();
    },
  };
}

/** A picture the person asked for goes first. */
function capturePriority() {
  let manual: { id: string | undefined; controller: AbortController } | null =
    null;
  function interrupt() {
    manual?.controller.abort();
    manual = null;
  }
  return {
    interrupt,
    reserve(id?: string) {
      interrupt();
      const entry = { id, controller: new AbortController() };
      manual = entry;
      return {
        signal: entry.controller.signal,
        current: () => manual === entry,
        release: () => {
          if (manual === entry) manual = null;
        },
      };
    },
    cancelCard(id: string) {
      if (manual?.id === id) interrupt();
    },
    busy: () => !!manual,
  };
}
