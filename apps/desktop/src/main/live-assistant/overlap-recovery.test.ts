import { EventEmitter } from "node:events";
import { afterEach, expect, test, vi } from "vitest";
import type { LiveOverlapJob } from "@nestor/contracts";
import { OverlapRecovery } from "./overlap-recovery";

const fork = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ utilityProcess: { fork } }));
afterEach(() => {
  vi.useRealTimers();
  fork.mockReset();
});

const time = (ms: number) => new Date(ms).toISOString();
const clip = {
  startedAt: time(0),
  endedAt: time(1152),
  sessionId: "qa",
  speaker: "them" as const,
  mimeType: "audio/pcm",
  bytes: new Uint8Array(3072),
};
function fixture() {
  vi.useFakeTimers();
  const worker = Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    postMessage: vi.fn<(job: LiveOverlapJob) => void>(),
  });
  fork.mockReturnValue(worker);
  const recovery = new OverlapRecovery({ home: "/qa", dir: "/test" });
  for (let i = 1; i <= 12; i++)
    recovery.write({ ...clip, endedAt: time(i * 96) });
  for (let i = 1; i <= 9; i++) {
    vi.setSystemTime(i * 128);
    recovery.track("Sam", new Float32Array(2048).fill(0.5));
    recovery.track("Alex", new Float32Array(2048).fill(0.25));
  }
  const run = (names = ["Sam", "Alex"]) =>
    recovery.recover(clip, new AbortController().signal, names);
  return { worker, recovery, run };
}

test("uses only the two matching tracks, even if tile order changes", async () => {
  const { worker, run } = fixture();
  const result = run(["Alex", "Sam"]);
  expect(worker.postMessage.mock.calls[0]?.[0].voices.map((x) => x[0])).toEqual(
    [0.25, 0.5],
  );
  worker.emit("message", ["Question one", "Question two"]);
  expect(await result).toEqual([
    { speakerName: "Alex", text: "Question one" },
    { speakerName: "Sam", text: "Question two" },
  ]);
  expect(worker.kill).toHaveBeenCalledOnce();
});

test("a different active participant forces unnamed separation", async () => {
  const { worker, run } = fixture();
  const result = run(["Mira", "Sam"]);
  expect(worker.postMessage.mock.calls[0]?.[0].voices).toHaveLength(1);
  worker.emit("message", ["One", "Two"]);
  expect((await result)?.map((line) => line.speakerName)).toEqual([
    undefined,
    undefined,
  ]);
});

test.each(["release", "timeout", "exit"])(
  "releases the worker on %s and discards late results",
  async (action) => {
    const { worker, run, recovery } = fixture();
    const result = run();
    if (action === "release") recovery.clear();
    if (action === "timeout") vi.advanceTimersByTime(4501);
    if (action === "exit") worker.emit("exit", 1);
    worker.emit("message", ["One", "Two"]);
    expect(await result).toBeUndefined();
    expect(worker.kill).toHaveBeenCalledTimes(action === "exit" ? 0 : 1);
    vi.advanceTimersByTime(12001);
    expect(await run()).toBeUndefined();
    expect(fork).toHaveBeenCalledOnce();
  },
);
