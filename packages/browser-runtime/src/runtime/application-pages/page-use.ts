import type { Page } from "playwright";
import type { ApplicationPreparationLease } from "../../pacing/application-preparation-scheduler";
import type { RuntimeState } from "../playwright-runtime-state";

export function takeExecutionHandoff(
  runtime: RuntimeState,
  key: string,
): ApplicationPreparationLease | null {
  const held = runtime.executionHandoffs.get(key);
  if (!held) return null;
  runtime.executionHandoffs.delete(key);
  held.detach();
  return held.lease;
}

export function handoffExecution(
  runtime: RuntimeState,
  key: string,
  lease: ApplicationPreparationLease,
  signal?: AbortSignal,
): void {
  takeExecutionHandoff(runtime, key)?.release();
  const release = () => takeExecutionHandoff(runtime, key)?.release();
  const timeout = setTimeout(release, 5_000);
  timeout.unref();
  runtime.executionHandoffs.set(key, {
    lease,
    detach: () => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", release);
    },
  });
  signal?.addEventListener("abort", release, { once: true });
  if (signal?.aborted) release();
}

export function usePage(runtime: RuntimeState, page: Page): () => void {
  runtime.pagesInUse.set(page, (runtime.pagesInUse.get(page) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (runtime.pagesInUse.get(page) ?? 1) - 1;
    if (count <= 0) runtime.pagesInUse.delete(page);
    else runtime.pagesInUse.set(page, count);
  };
}
