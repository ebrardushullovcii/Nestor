import { EventEmitter } from "node:events";
import type { Locator, Page } from "playwright";
import { afterEach, expect, test, vi } from "vitest";
import {
  LOOKUP_REQUEST_MAX_AGE_MS,
  watchControlRequests,
} from "./control-requests";

afterEach(() => vi.useRealTimers());

async function watch() {
  const page = Object.assign(new EventEmitter(), { isClosed: () => false });
  const frame = {};
  const element = {
    evaluate: vi.fn().mockResolvedValue(true),
    ownerFrame: () => Promise.resolve(frame),
    dispose: vi.fn().mockResolvedValue(undefined),
  };
  const locator = { elementHandles: () => Promise.resolve([element]) };
  const requests = watchControlRequests(
    page as unknown as Page,
    locator as unknown as Locator,
  );
  await requests.bound;
  const start = (type: string, owner: object = frame) => {
    const request = {
      frame: () => owner,
      resourceType: () => type,
      failure: () => ({ errorText: "ERR_CONNECTION_RESET" }),
    };
    page.emit("request", request);
    return request;
  };
  return { page, requests, start };
}

test("tracks only the control frame's fetch and XHR and records actual progress times", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000);
  const { page, requests, start } = await watch();
  try {
    for (const type of ["image", "eventsource", "websocket", "ping", "other"])
      page.emit("requestfinished", start(type));
    page.emit("requestfailed", start("fetch", {}));
    expect(requests.activity()).toEqual({ pending: false, lastAt: 0 });
    expect(requests.lookupFailure()).toBeNull();

    const xhr = start("xhr");
    vi.setSystemTime(2_500);
    expect(requests.activity()).toEqual({ pending: true, lastAt: 1_000 });
    page.emit("requestfailed", xhr);
    expect(requests.activity()).toEqual({ pending: false, lastAt: 2_500 });
    expect(requests.lookupFailure()).toBe("ERR_CONNECTION_RESET");
  } finally {
    requests.stop();
  }
});

test.each([
  { type: "Text/Event-Stream; charset=UTF-8", status: 200 },
  { type: "multipart/x-mixed-replace; boundary=frame", status: 200 },
  { type: "application/octet-stream", status: 101 },
  { type: "application/json", status: 204 },
])("drops a $status $type response at headers", async ({ type, status }) => {
  const { page, requests, start } = await watch();
  try {
    const request = start("fetch");
    expect(requests.activity().pending).toBe(true);
    page.emit("response", {
      request: () => request,
      headers: () => ({ "content-type": type }),
      status: () => status,
    });
    expect(requests.activity()).toEqual({ pending: false, lastAt: 0 });
    page.emit("requestfailed", request);
    expect(requests.lookupFailure()).toBeNull();
  } finally {
    requests.stop();
  }
});

test("ages out a request even when its response stays open", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000);
  const { page, requests, start } = await watch();
  try {
    const request = start("fetch");
    page.emit("response", {
      request: () => request,
      headers: () => ({ "content-type": "application/json" }),
      status: () => 200,
    });
    vi.advanceTimersByTime(LOOKUP_REQUEST_MAX_AGE_MS - 1);
    expect(requests.activity().pending).toBe(true);
    vi.advanceTimersByTime(1);
    page.emit("requestfinished", request);
    expect(requests.activity()).toEqual({ pending: false, lastAt: 0 });

    start("xhr");
    vi.advanceTimersByTime(LOOKUP_REQUEST_MAX_AGE_MS);
    expect(requests.activity()).toEqual({ pending: false, lastAt: 0 });
  } finally {
    requests.stop();
  }
});

test.each(["close", "crash"])(
  "clears pending activity on page %s",
  async (event) => {
    const { page, requests, start } = await watch();
    start("fetch");
    page.emit(event);
    expect(requests.activity()).toEqual({ pending: false, lastAt: 0 });
    expect(() => requests.checkPage()).toThrow(/page (closed|crashed)/u);
    expect(page.eventNames()).toEqual([]);
  },
);
