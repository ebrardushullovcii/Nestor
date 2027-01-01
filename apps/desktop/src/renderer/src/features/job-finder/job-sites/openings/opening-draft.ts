import { useSyncExternalStore, type SetStateAction } from "react";
import type { JobCommandOutput } from "@nestor/contracts";

type Preview = JobCommandOutput<"preview_source_lead">;
type PickedOpening = {
  board: string;
  row: Preview["openings"][number];
  checked: number;
  problem?: string;
};

// A save can finish after leaving a conversation, even after returning to
// a new mount of the same card. Both mounts must update the same selection.
export function draftField<T>(initial: T) {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => current,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(this: void, value: SetStateAction<T>) {
      current =
        typeof value === "function"
          ? (value as (previous: T) => T)(current)
          : value;
      for (const listener of listeners) listener();
    },
  };
}

export function useDraftField<T>(field: ReturnType<typeof draftField<T>>) {
  return [
    useSyncExternalStore(field.subscribe, field.read),
    field.set,
  ] as const;
}

export function createOpeningDraft() {
  return {
    saved: draftField(new Map<string, number>()),
    picks: draftField(new Map<string, PickedOpening>()),
    completed: new Map<string, Preview | "failed">(),
  };
}
