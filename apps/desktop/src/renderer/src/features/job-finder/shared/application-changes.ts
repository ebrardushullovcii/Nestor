import { changesApplicationStatus, type JobChange } from "@nestor/contracts";

/**
 * Reads again after any write that can change an application's status, on
 * the one policy every such screen shares (archive and restore, a stage
 * move, a resume approval and their Undo included), so no list keeps a row
 * another screen already moved. Batches a burst of writes without
 * postponing reads during continuous work.
 */
export function onApplicationChanges(
  refresh: () => void | Promise<void>,
  invalidate: () => void,
  alsoRefreshFor: readonly JobChange["cause"][] = [],
  watchedJobs?: ReadonlySet<number>,
) {
  let pending: ReturnType<typeof setTimeout> | undefined;
  const unsubscribe = window.nestor.jobs.onChange((change) => {
    if (
      !changesApplicationStatus(change) &&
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
