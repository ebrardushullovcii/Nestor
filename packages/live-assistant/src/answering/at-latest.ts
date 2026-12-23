/** What the task gives, or this when it takes longer. */
export async function atLatest<T>(
  task: Promise<T>,
  ms: number,
  otherwise: () => T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, ms));
  }).then(otherwise);
  try {
    return await Promise.race([task, late]);
  } finally {
    clearTimeout(timer);
  }
}
