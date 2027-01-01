import { type FitQueueConfig } from "./fit-queue-contract";
import { type FitBacklog } from "./fit-backlog";
import { type FitWork } from "./fit-queue-state";
import { type FitQueueContext } from "./fit-queue-context";
import { type FitApplicationPriority } from "./fit-application-priority";

export function bindWaitingListings(
  { deps, signal }: Pick<FitQueueConfig, "deps" | "signal">,
  { backlog, work }: { backlog: FitBacklog; work: FitWork },
  {
    eligible,
    pump,
    watchApplicationFitsWhileBusy,
  }: Pick<FitQueueContext, "eligible"> &
    Pick<FitApplicationPriority, "watchApplicationFitsWhileBusy"> & {
      pump: () => void;
    },
) {
  const { addPending } = backlog;
  const awaitFlight = (
    id: number,
    queuedAt: number,
    fresh: boolean,
    flight: Promise<void>,
  ) => {
    const existing = work.waitingMeta.get(id);
    if (existing) {
      existing.queuedAt = Math.min(existing.queuedAt, queuedAt);
      existing.fresh ||= fresh;
    } else {
      work.waitingMeta.set(id, { queuedAt, fresh });
    }
    if (work.waiting.has(id)) return;
    work.waiting.set(
      id,
      flight.then(() => {
        work.waiting.delete(id);
        const meta = work.waitingMeta.get(id);
        work.waitingMeta.delete(id);
        if (signal.aborted) return;
        const job = deps.store.getJobForFit(id);
        if (!eligible(job)) {
          watchApplicationFitsWhileBusy();
          return;
        }
        if (meta?.fresh) backlog.freshIds.add(id);
        addPending(id, meta?.queuedAt ?? queuedAt);
        pump();
      }),
    );
  };
  return awaitFlight;
}
