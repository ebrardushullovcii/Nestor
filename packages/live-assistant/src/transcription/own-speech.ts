import { isSmallTalk } from "../answering/question-intent";

export interface OwnPhrase {
  readonly text: string;
  readonly startedAt: string;
  readonly endedAt: string;
}
/** Longer than any question is remembered. */
const KEPT = 40;

const wordsIn = (text: string) => text.split(/\s+/u).filter(Boolean).length;

/** What the person said aloud, so an answered question isn't asked again. */
export function ownSpeech() {
  let phrases: { start: number; middle: number; words: number }[] = [];
  return {
    hear({ text, startedAt, endedAt }: OwnPhrase) {
      const start = Date.parse(startedAt);
      const middle = (start + Date.parse(endedAt)) / 2;
      const phrase = {
        start,
        middle,
        words: isSmallTalk(text) ? 0 : wordsIn(text),
      };
      phrases = [...phrases, phrase].slice(-KEPT);
    },
    /**
     * Said mostly after `from`: a person can begin before the other's phrase
     * counts as over. The loudspeaker in the microphone is heard with that
     * phrase, and with the next one, which starts at `until`.
     */
    words(from: string, until?: string) {
      const after = Date.parse(from);
      const before = until ? Date.parse(until) : Infinity;
      return phrases.reduce(
        (sum, { start, middle, words }) =>
          middle >= after && start < before ? sum + words : sum,
        0,
      );
    },
    clear() {
      phrases = [];
    },
  };
}
export type OwnSpeech = ReturnType<typeof ownSpeech>;
