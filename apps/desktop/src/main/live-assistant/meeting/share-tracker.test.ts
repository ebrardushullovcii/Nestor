import type { LiveImageInput } from "@nestor/contracts";
import { afterEach, expect, test, vi } from "vitest";
import { ShareFrames } from "./share-frames";
import { ShareTracker } from "./share-tracker";
import { MeetingShot } from "./meeting-shot";

const decode = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ nativeImage: { createFromBuffer: decode } }));
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  decode.mockReset();
});
function page(id: number) {
  return Uint8Array.from({ length: 160 * 96 }, (_, i) =>
    id && (i % 160) % (id + 3) < 2 ? 240 : 4,
  );
}
function image(id: number, size = 1): LiveImageInput {
  const bytes = new Uint8Array(size);
  bytes[0] = id;
  return { name: "meeting.jpg", mimeType: "image/jpeg", bytes };
}
function setup() {
  vi.useFakeTimers();
  let id = 0;
  let sharing = true;
  decode.mockImplementation((bytes: Buffer) => ({
    isEmpty: () => false,
    resize: () => ({
      toBitmap: () =>
        Buffer.from(
          Array.from(page(bytes[0]!), (value) => [
            value,
            value,
            value,
            255,
          ]).flat(),
        ),
    }),
  }));
  const capture = vi.fn(() => Promise.resolve(image(id)));
  const tracker = new ShareTracker(capture, () => sharing);
  const changed = vi.fn();
  const controller = new AbortController();
  const options = { signal: controller.signal, unfolding: false };
  tracker.sync(true, changed);
  return {
    tracker,
    capture,
    controller,
    options,
    changed,
    show: (n: number) => {
      id = n;
    },
    hide: () => {
      sharing = false;
    },
  };
}
test("rejects blanks, collapses pointer noise and revisits, expires old JPEGs and enforces both budgets", () => {
  const frames = new ShareFrames();
  let time = 1000;
  function show(id: number, size = 1) {
    const sample = page(id);
    for (let i = 0; i < 2; i++)
      frames.add({ image: image(id, size), sample, time: (time += 350) });
  }
  show(0);
  expect(frames.count).toBe(0);
  show(1);
  const noise = page(1);
  noise.fill(0, 2000, 2070);
  frames.add({ sample: noise, image: image(1), time: (time += 350) });
  expect(frames.revision).toBe(1);
  show(2);
  show(1);
  const ids = () => frames.images().map((x) => x.bytes[0]);
  expect(ids()).toEqual([2, 1]);
  for (let i = 3; i < 10; i++) show(i);
  expect(ids()).toEqual([4, 5, 6, 7, 8, 9]);
  show(10, 3 * 1024 * 1024);
  show(11, 3 * 1024 * 1024);
  expect(ids()).toEqual([10, 11]);
  expect(frames.size).toBe(6 * 1024 * 1024);
  frames.prune(time + 30000);
  expect(frames.ready).toBe(false);
  expect(frames.size).toBe(0);
});
test("waits for stable content after loading and for a distinct version on retry", async () => {
  const { tracker, options, show, capture } = setup();
  const first = tracker.collect(options);
  await vi.advanceTimersByTimeAsync(1000);
  expect(tracker.count).toBe(0);
  expect(decode).toHaveBeenCalledOnce();
  show(1);
  await vi.advanceTimersByTimeAsync(1000);
  const batch = await first;
  expect(batch.images).toHaveLength(1);
  expect(capture.mock.calls.length).toBeGreaterThan(decode.mock.calls.length);
  const retry = tracker.collect({ ...options, after: batch.version });
  await vi.advanceTimersByTimeAsync(1000);
  show(2);
  await vi.advanceTimersByTimeAsync(1000);
  expect((await retry).images.map((x) => x.bytes[0])).toEqual([1, 2]);
  expect(batch.current()).toBe(false);
  tracker.stop();
  expect(batch.lifetime.aborted).toBe(true);
});
test("unfolding tasks wait after the question and again after a scroll", async () => {
  const { tracker, options, show } = setup();
  show(1);
  await vi.advanceTimersByTimeAsync(3000);
  const sent = vi.fn();
  const pending = tracker.collect({ ...options, unfolding: true }).then(sent);
  await vi.advanceTimersByTimeAsync(1200);
  expect(sent).not.toHaveBeenCalled();
  show(2);
  await vi.advanceTimersByTimeAsync(1400);
  expect(sent).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1200);
  await pending;
  expect(sent).toHaveBeenCalledOnce();
  tracker.stop();
});
test("a stopped share clears views and cannot resume an old preview request", async () => {
  const { tracker, show, options, changed, hide, capture } = setup();
  show(1);
  const wait = tracker.collect(options);
  await vi.advanceTimersByTimeAsync(900);
  const batch = await wait;
  tracker.stop();
  tracker.sync(true, changed);
  await expect(
    tracker.collect({ ...options, after: batch.version }),
  ).rejects.toThrow("Share changed");
  expect(tracker.count).toBe(0);
  hide();
  capture.mockClear();
  await vi.advanceTimersByTimeAsync(1500);
  expect(capture).not.toHaveBeenCalled();
  expect(tracker.count).toBeUndefined();
});
test("a stuck loading screen times out without blocking the next question", async () => {
  const { tracker, options, controller } = setup();
  const wait = expect(tracker.collect(options)).rejects.toThrow("No clear");
  await vi.advanceTimersByTimeAsync(6600);
  await wait;
  const next = tracker.collect(options);
  controller.abort();
  await expect(next).rejects.toThrow();
  tracker.stop();
  expect(vi.getTimerCount()).toBe(0);
});
test("manual and background reads share one in-flight shot and drop obsolete results", async () => {
  const read = vi.fn(() => Promise.resolve(new Uint8Array([1])));
  const shot = new MeetingShot(read);
  const first = shot.capture();
  expect(shot.capture()).toBe(first);
  shot.reset();
  const next = shot.capture();
  await expect(first).rejects.toThrow("source changed");
  expect((await next).bytes[0]).toBe(1);
  expect(read).toHaveBeenCalledTimes(2);
});

test("background-tab acquisition counts toward the interval without overlapping reads", async () => {
  vi.useFakeTimers();
  let id = 1;
  const capture = vi.fn(
    () =>
      new Promise<LiveImageInput>((resolve) => {
        const frame = image(id);
        setTimeout(() => resolve(frame), 400);
      }),
  );
  const tracker = new ShareTracker(
    capture,
    () => true,
    (bytes) => page(bytes[0]!),
  );
  tracker.sync(true, vi.fn());
  await vi.advanceTimersByTimeAsync(450);
  expect(capture).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(500);
  expect(tracker.count).toBe(1);
  id = 2;
  await vi.advanceTimersByTimeAsync(1000);
  expect(tracker.count).toBe(2);
  expect(decode).not.toHaveBeenCalled();
  tracker.stop();
});
