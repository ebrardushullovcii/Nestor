import { traceSafe } from "@nestor/core/run-trace";
import type { Frame, Locator, Page, Request, Response } from "playwright";
import { presentControl } from "./present-control";

/** Allow a visibly loading control to wait for a slow lookup on its frame. */
export const LOOKUP_REQUEST_MAX_AGE_MS = 10_000;

export interface ControlRequests {
  bound: Promise<Frame | null>;
  activity: () => { pending: boolean; lastAt: number };
  checkPage: () => void;
  controlIsPresent: () => Promise<boolean>;
  lookupFailure: () => string | null;
  stop: () => void;
}

/** Bind before the action to see the fetch/XHR it starts in its own frame. */
export function watchControlRequests(
  page: Page,
  locator: Locator,
): ControlRequests {
  const pending = new Map<Request, number>();
  const failures = new Set<string>();
  let lastFinishedAt = 0;
  let ended: Error | undefined;
  let stopped = false;
  let frame: Frame | null = null;

  const started = (request: Request) => {
    const type = request.resourceType();
    if (type !== "fetch" && type !== "xhr") return;
    try {
      if (request.frame() === frame) pending.set(request, Date.now());
    } catch {
      // Service-worker requests have no frame.
    }
  };
  const finished = (request: Request): boolean => {
    const start = pending.get(request);
    pending.delete(request);
    const now = Date.now();
    if (start === undefined || now - start >= LOOKUP_REQUEST_MAX_AGE_MS)
      return false;
    lastFinishedAt = now;
    return true;
  };
  const failed = (request: Request) => {
    if (finished(request)) {
      failures.add(
        String(traceSafe(request.failure()?.errorText ?? "Request failed")),
      );
    }
  };
  const response = (answer: Response) => {
    const request = answer.request();
    if (!pending.has(request)) return;
    const contentType = answer.headers()["content-type"];
    const mediaType = contentType?.split(";", 1)[0]?.trim().toLowerCase();
    if (
      mediaType === "text/event-stream" ||
      mediaType === "multipart/x-mixed-replace" ||
      answer.status() === 101 ||
      answer.status() === 204
    )
      pending.delete(request);
  };
  const stop = () => {
    if (stopped) return;
    stopped = true;
    pending.clear();
    failures.clear();
    lastFinishedAt = 0;
    page.off("request", started);
    page.off("response", response);
    page.off("requestfinished", finished);
    page.off("requestfailed", failed);
    page.off("close", closed);
    page.off("crash", crashed);
    void bound
      .then(async () => (await control)?.dispose())
      .catch(() => undefined);
  };
  const closed = () => {
    ended = new Error("The browser page closed. Reopen it and observe again.");
    stop();
  };
  const crashed = () => {
    ended = new Error("The browser page crashed. Reopen it and observe again.");
    stop();
  };
  const checkPage = () => {
    if (!ended && page.isClosed()) closed();
    if (ended) throw ended;
  };
  page.on("close", closed);
  page.on("crash", crashed);
  const control = presentControl(locator).catch(() => null);
  const bound = control.then(async (element) => {
    frame = (await element?.ownerFrame().catch(() => null)) ?? null;
    if (frame && !stopped) {
      page.on("request", started);
      page.on("response", response);
      page.on("requestfinished", finished);
      page.on("requestfailed", failed);
    }
    return frame;
  });
  return {
    bound,
    activity: () => {
      const now = Date.now();
      let lastAt = lastFinishedAt;
      for (const [request, start] of pending) {
        if (now - start >= LOOKUP_REQUEST_MAX_AGE_MS) pending.delete(request);
        else lastAt = Math.max(lastAt, start);
      }
      return { pending: pending.size > 0, lastAt };
    },
    checkPage,
    controlIsPresent: async () => {
      checkPage();
      const present = await (await control)
        ?.evaluate((element) => element.isConnected)
        .catch(() => false);
      checkPage();
      return present === true;
    },
    lookupFailure: () => [...failures].join("; ") || null,
    stop,
  };
}
