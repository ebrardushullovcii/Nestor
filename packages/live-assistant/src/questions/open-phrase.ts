import type { LiveSuggestion } from "@nestor/contracts";
import {
  askedPart,
  hasQuestion,
  sameWords,
  withShown,
} from "../language/compare-words";
import { soundsLikeRequest } from "../language/phrase-end";
import { isSmallTalk } from "../language/question-intent";
import {
  joinWords,
  type Question,
  samePhrase,
  type Utterance,
} from "../language/speech";
import type { LiveServices } from "../ports";
import { OLD_MS, onceOlder } from "../timing";

/** A picture taken this soon after an answer is still about that question. */
const JUST_ASKED_MS = 20_000;

/** A dismissed one, should they want it after all. Its picture went with the card, so it takes a new one. */
const askedAgain = ({
  picture,
  ...card
}: LiveSuggestion & Utterance): Question => ({
  continued: false,
  update: false,
  ...card,
  visual: !!picture,
  plain: true,
});

/** Their latest words, and which of them were asked already. */
export function openPhrase(
  { clock }: Pick<LiveServices, "clock">,
  on: {
    readonly changed: () => void;
    /** Words of a phrase they may still be in went out. */
    readonly cut: () => void;
  },
) {
  const { changed } = on;
  let phrase: Utterance | undefined;
  /** The part of it that was not asked yet. */
  let open: Utterance | undefined;
  let last: Utterance | undefined;
  let asked: Utterance | undefined;
  let gone: Question | undefined;
  const before = askedPhrases();
  const { unasked } = before;

  const younger = <T extends Utterance>(speech: T | undefined, ms: number) =>
    speech && clock() - Date.parse(speech.heardAt) < ms ? speech : undefined;
  /** It went out, or was dismissed. What they add to `within` later is new. */
  function over(
    question: Utterance,
    within: readonly Utterance[],
    text: string,
  ) {
    const now = { ...question, text };
    // The answer to an older one can come later.
    if (!asked || asked.heardAt <= now.heardAt) asked = now;
    before.add(now, within);
    open = (phrase && unasked(phrase)) ?? undefined;
    // A phrase can end a moment after the pause at which it was asked.
    if (
      last &&
      (samePhrase(last, question) ||
        question.text.includes(last.text) ||
        last.heardAt <= question.heardAt)
    )
      last = undefined;
    on.cut();
    changed();
  }
  return {
    unasked,
    phrase: () => phrase,
    open: () => open,
    last: () => younger(last, OLD_MS),
    /** The newest question that went out, or was dismissed. */
    asked: () => asked,
    justAsked: () => younger(asked, JUST_ASKED_MS),
    /** Dismissed, and nothing was asked since: maybe by a slip. */
    slipped: () => (asked?.text === "" ? younger(gone, OLD_MS) : undefined),
    byNow: before.byNow,
    completed: before.completed,
    inFull: before.inFull,
    /** Their words so far, or null when nothing came of them. */
    hearing: (speech: Utterance | null) => {
      phrase = speech ?? undefined;
      open = (speech && unasked(speech)) ?? undefined;
      changed();
    },
    finished(speech: Utterance) {
      const next = phrase && phrase.heardAt > speech.heardAt;
      if (!next) phrase = open = undefined;
      if (!isSmallTalk(speech.text)) {
        last = speech;
        onceOlder({ clock }, { ...last, than: OLD_MS }, changed);
      }
      changed();
    },
    used: (question: Utterance, within: readonly Utterance[] = []) =>
      over(question, within, question.text),
    dismissed(card: LiveSuggestion & Utterance, within: readonly Utterance[]) {
      gone = askedAgain(card);
      before.dismiss(card);
      over(card, within, "");
    },
    clear() {
      phrase = open = asked = last = gone = undefined;
      before.clear();
      changed();
    },
  };
}
export type OpenPhrase = ReturnType<typeof openPhrase>;

/** More follows the words already asked. The recognizer may still change the last one. */
const NEW_WORDS = 2;
/** The open phrase, and those before it still to be decided. */
const MAX_PHRASES = 4;

const wordsOf = (text: string) => text.trim().split(/\s+/);

/** The phrase from its first word. */
const whole = ({ rest, text }: Utterance) => joinWords(rest?.after, text);

/** The words of a phrase that were asked, and the question they were in. */
interface Cut {
  readonly within: Utterance;
  readonly asked: string;
  /** Empty when it was dismissed. */
  readonly text: string;
  /** Its words to the end of the sentence, once the phrase is over. */
  readonly full?: string;
}
/** The words of a phrase after what had gone out of it before. */
function behind({ rest }: Utterance, words: string) {
  const all = wordsOf(words);
  return rest
    ? all.slice(askedPart(wordsOf(rest.after), all)).join(" ")
    : words;
}
/** Only the words that are in the question: an earlier one can stand before them. */
const own = ({ within, asked, text }: Cut, words: string) =>
  text.includes(asked) ? words : behind(within, words);
/** The latest words replace the ones that were on screen when it was asked. They are what it ends with, so "Can you" is its last one. */
function inFull(cut: Cut, words = cut.asked, text = cut.text) {
  const before = own(cut, cut.asked);
  const at = text.lastIndexOf(before);
  const after = text.slice(at + before.length);
  return at < 0 ? text : text.slice(0, at) + own(cut, words) + after;
}
const isEnd = (word = "") => /[.?!]$/.test(word);
/**
 * After a finished sentence, a whole question is a new one, not the rest. The
 * end of that sentence can come with it, when it was too short to be asked.
 */
function isNew(words: readonly string[], part: number) {
  const end = words.findIndex((word, n) => n >= part - 1 && isEnd(word)) + 1;
  const over = end > 0 && end < part + NEW_WORDS;
  return over && soundsLikeRequest(words.slice(end).join(" "));
}

/** Other words, not only another spelling of the same or an "okay?" behind them. */
function saysElse(asked: string, full: string) {
  const words = wordsOf(full);
  const more = words.slice(askedPart(wordsOf(asked), words)).join(" ");
  return !sameWords(asked, full) && !isSmallTalk(more);
}

/** Phrases of which words went out, or were dismissed, before they were over. */
function askedPhrases() {
  let cuts: readonly Cut[] = [];
  const cutIn = (speech: Utterance) =>
    cuts.find(({ within }) => samePhrase(within, speech));
  /** The question that went out, and what it is with the end of its sentence, as it is heard by now. `within`: the phrase up to there. */
  function byNow(speech: Utterance) {
    const before = cutIn(speech);
    const full = before && withShown(before.asked, whole(speech));
    const text = full && inFull(before, full);
    if (!text) return undefined;
    const other = text !== before.text && saysElse(before.asked, full);
    const { rest } = before.within;
    const within = { ...speech, ...(rest ? { rest } : {}) };
    within.text = behind(within, full);
    return { asked: before.text, text, full, other, within };
  }
  return {
    byNow,
    /** The words after the ones that were asked, or null. */
    unasked: (speech: Utterance): Utterance | null => {
      const before = cutIn(speech);
      if (!before) return speech;
      const words = wordsOf(whole(speech));
      const part = askedPart(wordsOf(before.asked), words);
      if (words.length - part < NEW_WORDS) return null;
      const after = words.slice(0, part).join(" ");
      const text = words.slice(part).join(" ");
      const asked = isNew(words, part) ? undefined : inFull(before, after);
      return {
        ...speech,
        text,
        startedAt: before.within.heardAt,
        rest: { after, ...(asked ? { asked } : {}) },
      };
    },
    /** The phrase is over, and nothing in it is left to ask. */
    completed: (speech: Utterance) => {
      const end = byNow(speech);
      cuts = cuts.map((cut) =>
        end && samePhrase(cut.within, speech)
          ? { ...cut, full: end.full }
          : cut,
      );
      return end;
    },
    /** A question that went out, with the end of every sentence in it that is over. */
    inFull: (question: string) =>
      cuts
        .filter(({ text }) => text === question)
        .reduce((text, cut) => inFull(cut, cut.full, text), question),
    add({ text }: Utterance, within: readonly Utterance[]) {
      const others = cuts.filter(
        (cut) => !within.some((phrase) => samePhrase(phrase, cut.within)),
      );
      cuts = [
        ...within.map((next) => ({ within: next, asked: whole(next), text })),
        ...others,
      ].slice(0, MAX_PHRASES);
    },
    /** Also where it began the phrase they are in now. */
    dismiss({ text }: Utterance) {
      cuts = cuts.map((cut) =>
        hasQuestion(cut.text, text) ? { ...cut, text: "" } : cut,
      );
    },
    clear() {
      cuts = [];
    },
  };
}
