import { EventEmitter } from "node:events";
import type { Page } from "playwright";
import { afterEach, expect, test, vi } from "vitest";
import { withPageConnectionLiveness } from "./browser-navigation";

afterEach(() => vi.useRealTimers());

test("main document bytes keep the same call alive beyond three minutes, and silence releases it for a fresh call", async () => {
  vi.useFakeTimers();
  const traffic = Object.assign(new EventEmitter(), {
    send: vi.fn().mockResolvedValue({
      frameTree: { frame: { id: "main", loaderId: "previous" } },
    }),
  });
  const page = Object.assign(new EventEmitter(), {
    context: () => ({ newCDPSession: () => Promise.resolve(traffic) }),
  }) as unknown as Page & EventEmitter;
  const work = vi.fn(() => new Promise<never>(() => {}));
  const finished = vi.fn();
  const first = withPageConnectionLiveness(page, work).catch(finished);
  await vi.advanceTimersByTimeAsync(0);
  traffic.emit("Network.responseReceived", {
    type: "Document",
    frameId: "main",
    requestId: "doc",
    response: { status: 200, mimeType: "text/html" },
  });
  for (let tick = 0; tick < 20; tick += 1) {
    await vi.advanceTimersByTimeAsync(12_000);
    traffic.emit("Network.dataReceived", { requestId: "doc", dataLength: 32 });
  }
  expect(finished).not.toHaveBeenCalled();
  expect(work).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(15_001);
  await first;
  expect(finished).toHaveBeenCalledOnce();
  expect(page.listenerCount("response")).toBe(0);
  expect(traffic.listenerCount("Network.dataReceived")).toBe(0);
  await expect(
    withPageConnectionLiveness(page, () => Promise.resolve("next read")),
  ).resolves.toBe("next read");
});

test("polls, child documents and streaming main-frame responses cannot extend the idle clock", async () => {
  vi.useFakeTimers();
  const traffic = Object.assign(new EventEmitter(), {
    send: vi.fn().mockResolvedValue({
      frameTree: { frame: { id: "main", loaderId: "initial" } },
    }),
  });
  const page = Object.assign(new EventEmitter(), {
    context: () => ({ newCDPSession: () => Promise.resolve(traffic) }),
  }) as unknown as Page & EventEmitter;
  const result = expect(
    withPageConnectionLiveness(page, () => new Promise(() => {})),
  ).rejects.toMatchObject({ name: "AbortError" });
  for (let second = 0; second < 16; second++) {
    await vi.advanceTimersByTimeAsync(1_000);
    for (const [frameId, type, mimeType] of [
      ["main", "Fetch", "application/json"],
      ["child", "Document", "text/html"],
      ["main", "Document", "text/event-stream"],
      ["main", "Document", "multipart/x-mixed-replace"],
    ]) {
      traffic.emit("Network.responseReceived", {
        frameId,
        type,
        requestId: "bg",
        response: { status: 200, mimeType },
      });
      traffic.emit("Network.dataReceived", { requestId: "bg", dataLength: 32 });
    }
    page.emit("requestfinished", {});
  }
  await result;
  expect(page.listenerCount("response")).toBe(0);
  expect(traffic.listenerCount("Network.dataReceived")).toBe(0);
});

test("a stalled optional CDP observer cannot delay an available page action", async () => {
  const page = Object.assign(new EventEmitter(), {
    context: () => ({ newCDPSession: () => new Promise(() => {}) }),
  }) as unknown as Page;
  await expect(
    withPageConnectionLiveness(page, () => Promise.resolve("clicked")),
  ).resolves.toBe("clicked");
});
