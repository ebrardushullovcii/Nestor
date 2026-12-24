/**
 * The catalog can be wrong about a model's window, and unknown models get an
 * assumed one. When the provider says the prompt is too long, send the call
 * again in a smaller window, as OpenCode does, instead of failing the answer.
 */
const SHARES = [1, 0.85, 0.7, 0.5, 0.35] as const;
const tooLong = (error: unknown) =>
  error instanceof Error && "kind" in error && error.kind === "too-long";

export async function answerFitting<T>(
  send: (share: number) => Promise<T>,
  { signal, again }: { signal: AbortSignal; again: () => boolean },
): Promise<T> {
  let last: unknown;
  for (const share of SHARES) {
    try {
      return await send(share);
    } catch (error) {
      if (signal.aborted || !tooLong(error) || !again()) throw error;
      last = error;
    }
  }
  throw last;
}
