import type { Utterance } from "../transcription/their-phrases";
import { soundsLikeRequest } from "../transcription/phrase-end";
import { askedPart, withShown } from "./asked-words";

/** More follows the words already asked. The recognizer may still change the last one. */
const NEW_WORDS = 2;
/** The open phrase, and those before it still to be decided. */
const MAX_PHRASES = 4;

const wordsOf = (text: string) => text.trim().split(/\s+/);
export const joinWords = (...texts: (string | undefined)[]) =>
  texts.filter(Boolean).join(" ");
/** The phrase from its first word. */
const whole = ({ rest, text }: Utterance) => joinWords(rest?.after, text);
export const samePhrase = (
  a: Utterance | undefined,
  b: Utterance | undefined,
) => !!a && a.utteranceId === b?.utteranceId;

/** The words of a phrase that were asked, and the question they were in. */
interface Cut {
  readonly within: Utterance;
  readonly asked: string;
  /** Empty when it was dismissed. */
  readonly text: string;
  /** Its words to the end of the sentence, once the phrase is over. */
  readonly full?: string;
}
/** The latest words replace the ones that were on screen when it was asked. */
const inFull = ({ asked, text }: Cut, words: string) =>
  text ? text.replace(asked, () => words) : undefined;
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

/** Phrases of which words went out, or were dismissed, before they were over. */
export function askedPhrases() {
  let cuts: readonly Cut[] = [];
  const cutIn = (speech: Utterance) =>
    cuts.find(({ within }) => samePhrase(within, speech));
  return {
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
    /** It is over. Returns the question that went out, with the end of its sentence. */
    completed: (speech: Utterance) => {
      const before = cutIn(speech);
      if (!before) return undefined;
      const full = withShown(before.asked, whole(speech));
      cuts = cuts.map((cut) => (cut === before ? { ...cut, full } : cut));
      return inFull(before, full);
    },
    /** A question that went out, with the end of every sentence in it that is over. */
    inFull: (question: string) =>
      cuts
        .filter(({ text }) => text === question)
        .reduce(
          (text, { asked, full = asked }) => text.replace(asked, () => full),
          question,
        ),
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
        cut.text.includes(text) ? { ...cut, text: "" } : cut,
      );
    },
    clear() {
      cuts = [];
    },
  };
}
