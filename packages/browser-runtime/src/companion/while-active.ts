export async function whileActive<T>(
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () =>
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error("Browser operation stopped."),
      );
    signal.addEventListener("abort", abort, { once: true });
  });
  const pending = work();
  void pending.catch(() => undefined);
  try {
    return await Promise.race([cancelled, pending]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
