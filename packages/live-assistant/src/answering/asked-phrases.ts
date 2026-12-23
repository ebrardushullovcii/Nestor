import type { Utterance } from "../transcription/their-phrases";
import { askedPart } from "./asked-words";

/** More follows the words already asked. The recognizer may still change the last one. */
const NEW_WORDS = 2;
/** The open phrase, and voices still being told apart. */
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
}
/** The latest words replace the ones that were on screen when it was asked. */
const restAfter = (
  { asked, text }: Cut,
  after: string,
): NonNullable<Utterance["rest"]> => ({
  after,
  ...(text ? { asked: text.replace(asked, () => after) } : {}),
});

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
      return {
        ...speech,
        text: words.slice(part).join(" "),
        startedAt: before.within.heardAt,
        rest: restAfter(before, words.slice(0, part).join(" ")),
      };
    },
    /** The question that went out, in all the words of its phrase. */
    completed: (speech: Utterance) => {
      const before = cutIn(speech);
      return before && restAfter(before, whole(speech)).asked;
    },
    has: (utteranceId: string) =>
      cuts.some(({ within }) => within.utteranceId === utteranceId),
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
