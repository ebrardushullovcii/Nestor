interface Phrase {
  readonly text: string;
  readonly startedAt: string;
}
/** Longer than any question is remembered. */
const KEPT = 40;

const wordsIn = (text: string) => text.split(/\s+/u).filter(Boolean).length;

/** What the person said aloud, so an answered question isn't asked again. */
export function ownSpeech() {
  let phrases: { at: number; words: number }[] = [];
  return {
    hear({ text, startedAt }: Phrase) {
      const phrase = { at: Date.parse(startedAt), words: wordsIn(text) };
      phrases = [...phrases, phrase].slice(-KEPT);
    },
    /** Counts phrases begun after `from`; the loudspeaker in the microphone starts with `until`. */
    words(from: string, until?: string) {
      const start = Date.parse(from);
      const end = until ? Date.parse(until) : Infinity;
      return phrases.reduce(
        (sum, { at, words }) => (at >= start && at < end ? sum + words : sum),
        0,
      );
    },
    clear() {
      phrases = [];
    },
  };
}
export type OwnSpeech = ReturnType<typeof ownSpeech>;
