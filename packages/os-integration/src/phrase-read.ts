import type { Session } from "transcribe-cpp";
import type { SpeechOptions } from "./speech-activity";

export type Read = {
  text: string;
  confidence: number | undefined;
  revision?: { before: string; revised: string };
};

const RATE = 16;
export const TAIL = 320 * RATE;
const SHORT_TAIL = 192 * RATE;
const RETRY_TAIL = 96 * RATE;
const UNCERTAIN = 0.9;

async function readWhole(
  session: Session,
  audio: Float32Array,
  vocabulary?: readonly string[],
): Promise<Read | undefined> {
  const result = await session.run(audio, {
    timestamps: "token",
    ...(vocabulary?.length ? { vocabulary } : {}),
  });
  const text = result.text.trim();
  if (result.truncated || result.aborted || !text) return;
  const tokens = result.tokens;
  const confidence = tokens.length
    ? tokens.reduce((sum, { p }) => sum + p, 0) / tokens.length
    : undefined;
  return { text, confidence };
}

/** Only vary the artificial silence, never trim a consonant. A retry of
 * unclear speech still needs confirmation even if its score rose. */
async function shortRead(session: Session, whole: Float32Array, late: boolean) {
  const padded = (tail: number) =>
    whole.subarray(0, whole.length - TAIL + tail);
  const first =
    (await readWhole(session, padded(SHORT_TAIL))) ??
    (await readWhole(session, whole));
  if (
    late ||
    (first && ((first.confidence ?? 1) >= UNCERTAIN || /\s/u.test(first.text)))
  )
    return first;
  const retry = await readWhole(session, padded(RETRY_TAIL));
  if (!retry || (retry.confidence ?? 0) <= (first?.confidence ?? 0))
    return first;
  // The two passes use the same samples. Agreement is not independent
  // evidence. In replay even a wrong word could score higher the second time.
  return { text: retry.text, confidence: first?.confidence ?? 0 };
}

/** One preceding phrase per source, in memory only. The detector includes
 * pre-roll in the next phrase, so take the gap from actual frame counts. */
export function phraseReader(options: SpeechOptions, corrections: boolean) {
  let previous: { text: string; audio: Float32Array } | undefined;
  let elapsed = 0;
  return {
    advance(samples: number, active: boolean) {
      if (!previous) return;
      elapsed += samples;
      if ((!active && elapsed > 3000 * RATE) || elapsed > 12000 * RATE)
        previous = undefined;
    },
    remember(audio: Float32Array | undefined, result: Read) {
      previous =
        corrections &&
        options.revise &&
        audio &&
        audio.length <= 10000 * RATE &&
        result.text &&
        (result.confidence ?? 0) >= UNCERTAIN
          ? { text: result.text, audio: audio.slice() }
          : undefined;
      elapsed = 0;
    },
    async read(session: Session, whole: Float32Array, late: boolean) {
      if (whole.length <= 1250 * RATE + TAIL)
        return shortRead(session, whole, late);
      const vocabulary = options.vocabulary?.();
      const current = await readWhole(session, whole, vocabulary);
      if (
        !previous ||
        late ||
        !current ||
        !options.revise ||
        !options.isCorrection?.(current.text) ||
        (current.confidence ?? 0) < UNCERTAIN
      )
        return current;
      const joined = new Float32Array(previous.audio.length + elapsed + TAIL);
      joined.set(previous.audio);
      joined.set(whole, joined.length - whole.length);
      const both = await readWhole(session, joined, vocabulary);
      if (!both || (both.confidence ?? 0) < UNCERTAIN) return current;
      const before = previous.text;
      const revised = options.revise(
        { before, correction: current.text, joined: both.text },
        vocabulary ?? [],
      );
      return revised ? { ...current, revision: { before, revised } } : current;
    },
  };
}
