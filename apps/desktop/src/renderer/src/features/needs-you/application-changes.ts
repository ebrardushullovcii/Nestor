import type { JobChange } from "@nestor/contracts";

/** Batch a burst of writes without postponing reads during continuous work. */
export function onApplicationChanges(
  refresh: () => void | Promise<void>,
  invalidate: () => void,
  alsoRefreshFor: readonly JobChange["cause"][] = [],
  watchedJobs?: ReadonlySet<number>,
) {
  let pending: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = window.nestor.jobs.onChange((change) => {
    if (
      change.cause !== "application" &&
      !alsoRefreshFor.includes(change.cause)
    )
      return;
    if (
      watchedJobs &&
      change.ids &&
      !change.ids.some((id) => watchedJobs.has(id))
    )
      return;
    invalidate();
    if (pending !== undefined) return;
    pending = setTimeout(() => {
      pending = undefined;
      void refresh();
    }, 120);
  });
  return () => {
    clearTimeout(pending);
    unsubscribe();
  };
}
