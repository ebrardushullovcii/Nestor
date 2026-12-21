/**
 * The catalog can be wrong about a model's window, and unknown models get an
 * assumed one. When the provider says the prompt is too long, send the call
 * again in a smaller window, as OpenCode does, instead of failing the answer.
 */
const SHARES = [1, 0.85, 0.7, 0.5, 0.35] as const;
const TOO_LONG =
  /input too long|context_length_exceeded|maximum context length|context window.*exceed|prompt.*too (?:long|large)|too many (?:input )?tokens|request too large/iu;

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export async function answerFitting<T>(
  send: (share: number) => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  let last: unknown;
  for (const share of SHARES) {
    try {
      return await send(share);
    } catch (error) {
      if (signal.aborted || !TOO_LONG.test(message(error))) throw error;
      last = error;
    }
  }
  throw last;
}
