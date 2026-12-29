import type { LiveAssistantEvent, LiveChatKey } from "@nestor/contracts";
import { useLayoutEffect, useSyncExternalStore } from "react";
import {
  applyLiveEvent,
  initialViewState,
  type LiveViewState,
} from "./apply-live-event";

type Snapshot =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; view: LiveViewState };

const AT_ONCE: ReadonlySet<LiveAssistantEvent["type"]> = new Set([
  "chat-key",
  "voice",
  "draft",
  "draft-image",
  "draft-attachments",
  "typing",
  "settings",
  "session",
  "status",
  "layer",
  "sound",
  "ending",
]);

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

  // Keep the state current while hidden without rendering each fragment.
  // Capture and session controls must still take effect immediately.
  let dirty = false;
  let frame: number | undefined;
  function paint() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    if (!dirty) return;
    dirty = false;
    publish(snapshot);
  }
  function visibilityChanged() {
    if (snapshot.status !== "ready") return;
    if (!document.hidden && !snapshot.view.windowHidden) paint();
    else if (frame !== undefined) {
      cancelAnimationFrame(frame);
      frame = undefined;
    }
  }
  function update(event: LiveAssistantEvent) {
    if (snapshot.status !== "ready") return;
    const view = applyLiveEvent(snapshot.view, event);
    if (view === snapshot.view) return;
    snapshot = { status: "ready", view };
    dirty = true;
    if (AT_ONCE.has(event.type)) return paint();
    if (event.type === "window-visibility") return visibilityChanged();
    if (document.hidden || snapshot.view.windowHidden) return;
    if (
      (event.type === "turn-delta" || event.type === "prep-text") &&
      !window.location.hash.startsWith("#/live-assistant/popup")
    )
      frame ??= requestAnimationFrame(paint);
    else paint();
  }

  function start() {
    document.addEventListener("visibilitychange", visibilityChanged);
    started = true;
    const pending: LiveAssistantEvent[] = [];
    window.nestor.liveAssistant.onEvent((event) => {
      if (snapshot.status === "ready") update(event);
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
    take(command: Command) {
      if (snapshot.status !== "ready" || snapshot.view.chat[0] !== command)
        return false;
      const { view } = snapshot;
      publish({ status: "ready", view: { ...view, chat: view.chat.slice(1) } });
      return true;
    },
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

type Command = LiveViewState["chat"][number];

/** One per commit, including those received before mount. An image goes
 * into the box before the next Send reads it, even without a paint. */
export function useChatCommand<T extends Command["type"]>(
  type: T,
  act: (command: Extract<Command, { type: T }>) => void,
  keys?: readonly LiveChatKey[],
) {
  const command = useLiveValue((view) => view.chat[0]);
  useLayoutEffect(() => {
    if (command?.type !== type) return;
    if (command.type === "chat-key" && keys && !keys.includes(command.key))
      return;
    if (store.take(command)) act(command as Extract<Command, { type: T }>);
  }, [type, command, keys, act]);
}
