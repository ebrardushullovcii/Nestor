import { type FitLane, type FitQueueConfig } from "./fit-queue-contract";

type BacklogConfig = Pick<FitQueueConfig, "options" | "requests">;

export function createFitBacklog({ options, requests }: BacklogConfig) {
  const ranks = (ids: readonly number[]) =>
    new Map(ids.map((id, index) => [id, index]));
  const backlog = {
    pending: new Map<number, number>(),
    freshIds: new Set<number>(),
    seen: new Set<number>(),
    employerPriority: new Set<number>(),
    visibleOrder: ranks([]),
    savedOrder: ranks([]),
  };
  const addPending = (id: number, queuedAt = requests.now()) =>
    backlog.pending.set(
      id,
      Math.min(queuedAt, backlog.pending.get(id) ?? queuedAt),
    );
  const laneFor = (id: number): FitLane =>
    backlog.visibleOrder.has(id)
      ? "visible"
      : options?.backgroundIds?.has(id) && !backlog.employerPriority.has(id)
        ? "background"
        : "priority";
  const orderedPending = () =>
    [...backlog.pending.keys()].sort(
      (a, b) =>
        (backlog.visibleOrder.get(a) ?? backlog.visibleOrder.size) -
          (backlog.visibleOrder.get(b) ?? backlog.visibleOrder.size) ||
        Number(backlog.employerPriority.has(b)) -
          Number(backlog.employerPriority.has(a)) ||
        Number(laneFor(a) === "background") -
          Number(laneFor(b) === "background") ||
        Number(backlog.freshIds.has(b)) - Number(backlog.freshIds.has(a)) ||
        (backlog.savedOrder.get(a) ?? backlog.savedOrder.size) -
          (backlog.savedOrder.get(b) ?? backlog.savedOrder.size),
    );
  const hasPendingFresh = () => {
    for (const id of backlog.pending.keys())
      if (backlog.freshIds.has(id) && laneFor(id) !== "background") return true;
    return false;
  };
  const hasPendingPriority = () => {
    for (const id of backlog.pending.keys())
      if (laneFor(id) !== "background") return true;
    return false;
  };
  return Object.assign(backlog, {
    addPending,
    ranks,
    laneFor,
    orderedPending,
    hasPendingFresh,
    hasPendingPriority,
  });
}

export type FitBacklog = ReturnType<typeof createFitBacklog>;
