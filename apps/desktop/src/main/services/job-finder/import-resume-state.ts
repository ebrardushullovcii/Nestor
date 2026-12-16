const activeDesktopImports = new Map<Promise<unknown>, AbortController>();

export function isDesktopResumeImportActive(): boolean {
  return activeDesktopImports.size > 0;
}

export function trackDesktopResumeImport(
  work: Promise<unknown>,
  controller: AbortController,
): void {
  activeDesktopImports.set(work, controller);
  void work
    .finally(() => activeDesktopImports.delete(work))
    .catch(() => undefined);
}

/**
 * Stops every import this window started and waits for each to end, so a
 * reset never races a file copy or profile write it is about to clear.
 */
export async function stopDesktopResumeImports(): Promise<void> {
  for (const controller of activeDesktopImports.values()) controller.abort();
  await Promise.allSettled([...activeDesktopImports.keys()]);
}
