import { afterEach, expect, test, vi } from "vitest";
import { frameEvents } from "./popup-events";

afterEach(() => vi.unstubAllGlobals());

function stream() {
  let frame: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frame = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    frame = undefined;
  });
  const deliver = vi.fn();
  return { ...frameEvents(deliver), deliver, paint: () => frame?.(0) };
}

const delta = (turnId: string, text: string) =>
  ({ type: "turn-delta", turnId, text }) as const;

test("the popup delivers fragments in order once per frame and drops them on unsubscribe", () => {
  const events = stream();
  events.push(delta("first", "One"));
  events.push(delta("first", " two"));
  expect(events.deliver).not.toHaveBeenCalled();
  events.paint();
  expect(events.deliver).toHaveBeenCalledWith(delta("first", "One two"));
  events.push(delta("first", " three"));
  events.cancel();
  events.paint();
  expect(events.deliver).toHaveBeenCalledTimes(1);
});

test("different answers and session changes flush pending text even while hidden", () => {
  const events = stream();
  events.push(delta("first", "one"));
  events.push(delta("second", "two"));
  events.push({ type: "session", session: null });
  events.paint();
  expect(events.deliver.mock.calls).toEqual([
    [delta("first", "one")],
    [delta("second", "two")],
    [{ type: "session", session: null }],
  ]);
});
