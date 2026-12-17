import type { LiveAssistantEvent } from "@nestor/contracts";

/** Coalesce adjacent answer fragments before crossing the isolated bridge.
 * A final turn, restart or session change cannot overtake pending text. */
export function frameEvents(deliver: (event: LiveAssistantEvent) => void) {
  let pending: Extract<LiveAssistantEvent, { type: "turn-delta" }> | undefined;
  let frame: number | undefined;
  function cancel() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    pending = undefined;
  }
  function flush() {
    const event = pending;
    cancel();
    if (event) deliver(event);
  }
  return {
    push(event: LiveAssistantEvent) {
      if (event.type !== "turn-delta") {
        flush();
        deliver(event);
        return;
      }
      if (pending && pending.turnId !== event.turnId) flush();
      pending = pending ? { ...event, text: pending.text + event.text } : event;
      frame ??= requestAnimationFrame(flush);
    },
    cancel,
  };
}
