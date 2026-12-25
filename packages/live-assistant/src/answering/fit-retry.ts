/**
 * The catalog can be wrong about a model's window, and unknown models get an
 * assumed one. When the provider says the prompt is too long, send the call
 * again in a smaller window, as OpenCode does, instead of failing the answer.
 */
const SHARES = [1, 0.85, 0.7, 0.5, 0.35] as const;

/** What one try sends of the call so far. */
export interface Fit {
  readonly share: number;
  /** With the pictures of earlier questions. */
  readonly pictures: boolean;
}

const kindOf = (error: unknown) =>
  error instanceof Error && "kind" in error ? error.kind : undefined;

/** Providers word it in many ways, so a refusal without a known reason counts. A picture can also trip a content filter. */
const REFUSALS: readonly unknown[] = [
  "too-long",
  "picture",
  "refused",
  "blocked",
];
export const mayBePictures = (error: unknown) =>
  REFUSALS.includes(kindOf(error));

/** Without the earlier pictures first: they weigh the most and are told in words. */
function smaller(fit: Fit, error: unknown): Fit | undefined {
  if (fit.pictures && mayBePictures(error)) return { ...fit, pictures: false };
  const share = SHARES.find((next) => next < fit.share);
  return kindOf(error) === "too-long" && share ? { ...fit, share } : undefined;
}

export async function answerFitting<T>(
  send: (fit: Fit) => Promise<T>,
  {
    signal,
    again,
    pictured = () => false,
  }: {
    signal: AbortSignal;
    again: () => boolean;
    /** The last try had pictures of earlier questions. */
    pictured?: () => boolean;
  },
): Promise<T> {
  let fit: Fit = { share: SHARES[0], pictures: true };
  for (;;) {
    try {
      return await send(fit);
    } catch (error) {
      const next = smaller({ ...fit, pictures: pictured() }, error);
      if (signal.aborted || !next || !again()) throw error;
      fit = next;
    }
  }
}
