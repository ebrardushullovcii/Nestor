import type { LiveAssistantEvent } from "@nestor/contracts";
import { useSyncExternalStore } from "react";
import {
  applyLiveEvent,
  initialViewState,
  type LiveViewState,
} from "./apply-live-event";

type Snapshot =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; view: LiveViewState };

/**
 * One store per window: subscribes before reading so no event is lost,
 * buffers events until the first state arrives, then applies each in order.
 */
function createLiveStore() {
  let snapshot: Snapshot = { status: "loading" };
  let started = false;
  const listeners = new Set<() => void>();
  const publish = (next: Snapshot) => {
    snapshot = next;
    listeners.forEach((listener) => listener());
  };

  function start() {
    started = true;
    const pending: LiveAssistantEvent[] = [];
    window.nestor.liveAssistant.onEvent((event) => {
      if (snapshot.status === "ready")
        publish({
          status: "ready",
          view: applyLiveEvent(snapshot.view, event),
        });
      else if (snapshot.status === "loading") pending.push(event);
    });
    window.nestor.liveAssistant
      .getState()
      .then((state) => {
        const view = pending.reduce(applyLiveEvent, initialViewState(state));
        pending.length = 0;
        publish({ status: "ready", view });
      })
      .catch((error: unknown) => {
        pending.length = 0;
        publish({
          status: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      });
  }

  return {
    subscribe: (listener: () => void) => {
      if (!started) start();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
  };
}

const store = createLiveStore();

export function useLiveStore(): Snapshot {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

/** Subscribe to a scalar or an existing state reference. React skips all
 * updates where the selected value is unchanged. */
export function useLiveValue<T>(select: (view: LiveViewState) => T) {
  return useSyncExternalStore(store.subscribe, () => {
    const current = store.getSnapshot();
    return current.status === "ready" ? select(current.view) : undefined;
  });
}
