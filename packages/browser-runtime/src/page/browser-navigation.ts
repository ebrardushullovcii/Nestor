import { createConnectionIdleTimeout } from "@nestor/core";
import type { CDPSession, Page, Request, Response } from "playwright";
import { hasUnboundedOrNoBody } from "./network-response-shape";

export const PAGE_CONNECTION_IDLE_MS = 15_000;

// The optional CDP observer belongs to the page. A slow attachment must not
// delay the action it is observing. Each wait subscribes only for its lifetime.
interface DocumentTraffic {
  observers: Set<() => void>;
  listen?: () => void;
  unlisten?: () => void;
}

const trafficObservers = new WeakMap<Page, DocumentTraffic>();

async function observeDocumentBytes(page: Page, traffic: DocumentTraffic) {
  let session: CDPSession | undefined;
  try {
    session = await page.context().newCDPSession(page);
    let mainFrameId: string | null = null;
    let requestId: string | null = null;
    const initialDocuments = new Map<string, string | null>();
    session.on("Network.responseReceived", (event) => {
      if (event.type !== "Document" || !event.frameId) return;
      const id = hasUnboundedOrNoBody(
        event.response.status,
        event.response.mimeType,
      )
        ? null
        : event.requestId;
      if (!mainFrameId) initialDocuments.set(event.frameId, id);
      else if (event.frameId === mainFrameId) requestId = id;
    });
    await session.send("Network.enable");
    const { frameTree } = await session.send("Page.getFrameTree");
    const main = frameTree.frame;
    mainFrameId = main.id;
    // The operation may already have committed its document. Its loader id
    // identifies the document request even when this session missed headers.
    requestId = initialDocuments.has(main.id)
      ? (initialDocuments.get(main.id) ?? null)
      : hasUnboundedOrNoBody(200, main.mimeType)
        ? null
        : main.loaderId;
    initialDocuments.clear();
    const connected = session;
    const data = (event: { requestId: string; dataLength: number }) => {
      if (event.requestId === requestId && event.dataLength > 0)
        for (const progress of traffic.observers) progress();
    };
    traffic.listen = () => connected.on("Network.dataReceived", data);
    traffic.unlisten = () => connected.off("Network.dataReceived", data);
    if (traffic.observers.size) traffic.listen();
  } catch {
    await session?.detach().catch(() => undefined);
  }
}

function watchDocumentBytes(page: Page, progress: () => void) {
  let traffic = trafficObservers.get(page);
  if (!traffic) {
    traffic = { observers: new Set() };
    trafficObservers.set(page, traffic);
    if (typeof page.context?.()?.newCDPSession === "function")
      void observeDocumentBytes(page, traffic);
  }
  if (!traffic.observers.size) traffic.listen?.();
  traffic.observers.add(progress);
  return () => {
    traffic.observers.delete(progress);
    if (!traffic.observers.size) traffic.unlisten?.();
  };
}

export function isMainDocumentRequest(page: Page, request: Request): boolean {
  if (!request.isNavigationRequest()) return false;
  try {
    return request.frame() === page.mainFrame();
  } catch {
    // A service worker or an uncommitted child frame has no frame.
    return false;
  }
}

/** Navigation has no total deadline. A silent connection returns its cause to the caller. */
export async function withNavigationLiveness<T>(
  page: Page,
  navigate: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
): Promise<T> {
  return withPageConnectionLiveness(page, navigate, parent, () => {
    // Keep the page available for inspection and a new model decision.
    void page.evaluate(() => window.stop()).catch(() => undefined);
  });
}

/** Only delivery of the main document can extend a wait on this page. */
export async function withPageConnectionLiveness<T>(
  page: Page,
  work: (signal: AbortSignal) => Promise<T>,
  parent?: AbortSignal,
  onStop?: () => void,
): Promise<T> {
  parent?.throwIfAborted();
  const idle = createConnectionIdleTimeout(PAGE_CONNECTION_IDLE_MS);
  const signal = parent ? AbortSignal.any([parent, idle.signal]) : idle.signal;
  let rejectWork!: (reason: unknown) => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    rejectWork = reject;
  });
  const abort = () => {
    rejectWork(signal.reason);
    onStop?.();
  };
  const closed = () =>
    rejectWork(
      new Error("The browser page closed. Reopen it and observe again."),
    );
  const crashed = () =>
    rejectWork(
      new Error("The browser page crashed. Reopen it and observe again."),
    );
  const unwatch = watchDocumentBytes(page, idle.progress);
  const headers = (response?: Response) => {
    if (
      response?.request &&
      isMainDocumentRequest(page, response.request()) &&
      !hasUnboundedOrNoBody(
        response.status(),
        response.headers()["content-type"],
      )
    )
      idle.progress();
  };
  page.on?.("response", headers);
  page.on?.("domcontentloaded", idle.progress);
  page.on?.("close", closed);
  page.on?.("crash", crashed);
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    return await Promise.race([work(signal), stopped]);
  } finally {
    idle.cleanup();
    signal.removeEventListener("abort", abort);
    page.off?.("response", headers);
    page.off?.("domcontentloaded", idle.progress);
    page.off?.("close", closed);
    page.off?.("crash", crashed);
    unwatch();
  }
}
