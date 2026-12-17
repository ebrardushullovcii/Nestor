import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { streamingRoute, waitForSpeechWorkers } from "./streaming-route";

const workers = vi.hoisted(() => ({
  postMessage: vi.fn(),
  terminate: vi.fn(),
  events: null as EventEmitter | null,
}));
vi.mock("electron", () => ({
  utilityProcess: {
    fork: () => {
      const worker = Object.assign(new EventEmitter(), {
        postMessage: workers.postMessage,
        kill: vi.fn(),
      });
      workers.events = worker;
      return worker;
    },
  },
}));
vi.mock("./speech-model", () => ({ speechModelReady: () => true }));
vi.mock("node:worker_threads", () => ({
  Worker: class extends EventEmitter {
    constructor() {
      super();
      workers.events = this;
    }
    postMessage = workers.postMessage;
    terminate = workers.terminate;
  },
}));

function open(model: "parakeet" | "fastconformer" = "fastconformer") {
  vi.clearAllMocks();
  const route = streamingRoute("/test", {
    folder: "/speech",
    pauseMs: 850,
    model,
  });
  if (!route.ok) throw new Error(route.detail);
  const caption = vi.fn(),
    error = vi.fn();
  const stream = route.value.open(caption, error);
  return { stream, caption, error, worker: workers.events! };
}

test("pause cancels cooperatively even before the native recognizer is ready", async () => {
  const { stream, worker, caption, error } = open();
  stream.close();
  stream.close();
  worker.emit("message", { chunk: packet("them"), text: "late" });
  worker.emit("exit", 0);
  await stream.finish();
  expect(workers.terminate).not.toHaveBeenCalled();
  expect(workers.postMessage.mock.calls).toEqual([["cancel"]]);
  expect(caption).not.toHaveBeenCalled();
  expect(error).not.toHaveBeenCalled();
});

test("a normal finish delivers the last caption and lets the worker exit", async () => {
  const { stream, worker, caption, error } = open();
  const done = stream.finish();
  worker.emit("message", { chunk: packet("them"), text: "last" });
  worker.emit("message", null);
  worker.emit("exit", 0);
  await done;
  expect(caption).toHaveBeenCalledWith(packet("them"), "last");
  expect(error).not.toHaveBeenCalled();
  expect(workers.postMessage.mock.calls).toEqual([[null]]);
  expect(workers.terminate).not.toHaveBeenCalled();
});

test("app shutdown waits for cancelled native workers to actually exit", async () => {
  const first = open();
  first.stream.close();
  const second = open();
  second.stream.close();
  const done = vi.fn();
  const shutdown = waitForSpeechWorkers().then(done);
  first.worker.emit("exit", 0);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(done).not.toHaveBeenCalled();
  second.worker.emit("exit", 0);
  await shutdown;
  expect(done).toHaveBeenCalledOnce();
});

const packet = (speaker: "me" | "them") => ({
  sessionId: "test",
  startedAt: "2026-12-17T01:00:00.000Z",
  endedAt: "2026-12-17T01:00:00.096Z",
  speaker,
  mimeType: "audio/pcm",
  bytes: new Uint8Array(3072),
});

test("packets drain in order before a single finish, even with two sources", async () => {
  const { stream, worker } = open();
  const first = packet("them"),
    next = packet("me");
  stream.write(first);
  stream.write(next);
  const done = stream.finish();
  stream.write(first);
  void stream.finish();
  expect(workers.postMessage.mock.calls).toEqual([[first]]);
  worker.emit("message", "ready");
  worker.emit("message", "ready");
  expect(workers.postMessage.mock.calls).toEqual([[first], [next], [null]]);
  worker.emit("message", null);
  worker.emit("exit", 0);
  await done;
});

test("a stalled decoder reports overload once and discards its backlog on cancellation", async () => {
  const { stream, worker, error } = open();
  for (let i = 0; i < 64; i++) {
    stream.write(packet("me"));
    stream.write(packet("them"));
  }
  expect(error).not.toHaveBeenCalled();
  for (let i = 0; i < 100; i++) stream.write(packet("me"));
  worker.emit("message", "ready");
  expect(error).toHaveBeenCalledOnce();
  expect(error).toHaveBeenCalledWith(expect.stringContaining("fell behind"));
  expect(workers.postMessage.mock.calls).toEqual([[packet("me")], ["cancel"]]);
  worker.emit("exit", 0);
  await stream.finish();
});

test("adjusting the silence threshold leaves an in-flight packet and its queue intact", async () => {
  const { stream, worker } = open();
  const first = packet("me"),
    second = packet("them");
  stream.write(first);
  stream.setPause?.(300);
  stream.write(second);
  expect(workers.postMessage.mock.calls).toEqual([[first], [{ pauseMs: 300 }]]);
  worker.emit("message", "ready");
  const done = stream.finish();
  stream.setPause?.(500);
  worker.emit("message", "ready");
  expect(workers.postMessage.mock.calls).toEqual([
    [first],
    [{ pauseMs: 300 }],
    [second],
    [null],
  ]);
  worker.emit("message", null);
  worker.emit("exit", 0);
  await done;
});

test("a cold Parakeet start catches up with both sources, then uses the normal backlog limit", () => {
  const { stream, worker, error } = open("parakeet");
  for (let i = 0; i < 125; i++) {
    stream.write(packet("me"));
    stream.write(packet("them"));
  }
  expect(error).not.toHaveBeenCalled();
  worker.emit("message", { chunk: packet("me"), text: "first" });
  stream.write(packet("them"));
  expect(error).not.toHaveBeenCalled();
  for (let i = 0; i < 251; i++) worker.emit("message", "ready");
  expect(workers.postMessage).toHaveBeenCalledTimes(251);
  for (let i = 0; i < 210; i++) stream.write(packet("them"));
  expect(error).toHaveBeenCalledOnce();
  worker.emit("exit", 0);
});

test("a cold Parakeet audio test can finish after ten seconds but cannot hang", async () => {
  vi.useFakeTimers();
  try {
    for (const stalled of [false, true]) {
      const { stream, worker, error } = open("parakeet");
      stream.write(packet("me"));
      const done = stream.finish();
      await vi.advanceTimersByTimeAsync(12_000);
      expect(error).not.toHaveBeenCalled();
      if (stalled) await vi.advanceTimersByTimeAsync(8000);
      else worker.emit("message", null);
      await done;
      expect(error).toHaveBeenCalledTimes(stalled ? 1 : 0);
      worker.emit("exit", 0);
    }
  } finally {
    vi.useRealTimers();
  }
});

test("a stuck Parakeet startup has a hard limit and releases its queue on pause", () => {
  const { stream, worker, error } = open("parakeet");
  for (let i = 0; i < 385; i++) stream.write(packet("them"));
  expect(error).not.toHaveBeenCalled();
  stream.write(packet("them"));
  expect(error).toHaveBeenCalledOnce();
  stream.close();
  worker.emit("message", "ready");
  expect(workers.postMessage.mock.calls).toEqual([
    [packet("them")],
    ["cancel"],
  ]);
  worker.emit("exit", 0);
});

test("a mic switch drops stale mic results but drains the remote packets in order", () => {
  const { stream, worker, caption } = open("parakeet");
  const mic = packet("me"),
    remote = packet("them");
  stream.write(mic);
  stream.write(mic);
  stream.write(remote);
  stream.resetMicrophone?.();
  stream.write(mic);
  worker.emit("message", { chunk: mic, text: "stale" });
  worker.emit("message", "ready");
  worker.emit("message", { chunk: remote, text: "remote" });
  worker.emit("message", "ready");
  worker.emit("message", { chunk: mic, text: "new" });
  expect(workers.postMessage.mock.calls).toEqual([
    [mic],
    ["reset-microphone"],
    [remote],
    [mic],
  ]);
  expect(caption).toHaveBeenCalledTimes(2);
  expect(caption).toHaveBeenNthCalledWith(1, remote, "remote");
  expect(caption).toHaveBeenNthCalledWith(2, mic, "new");
  stream.close();
  worker.emit("exit", 0);
});
test("a malformed response cannot reach the caption callback", () => {
  const { worker, caption, error } = open();
  worker.emit("message", { chunk: {}, text: "fake" });
  expect(error).toHaveBeenCalledWith(
    expect.stringContaining("Invalid speech worker response"),
  );
  expect(caption).not.toHaveBeenCalled();
  worker.emit("exit", 0);
});
