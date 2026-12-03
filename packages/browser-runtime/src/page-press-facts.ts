import type {
  ApplyClickFacts,
  SubmissionActionRequest,
  SubmissionFieldAction,
} from "@nestor/contracts";
import { traceSafe } from "@nestor/core/run-trace";
import {
  defaultTreeAdapter,
  parse,
  type DefaultTreeAdapterTypes,
} from "parse5";
import type { Page, Request, Response } from "playwright";
import { readPageMutationResponseText } from "./mutation-response-body";
import { rememberApplicationSubmitRequest } from "./attachment-upload-ledger";
import { hasUnboundedOrNoBody } from "./network-response-shape";
import { PAGE_CONNECTION_IDLE_MS } from "./browser-navigation";
import {
  isGraphQlReadBody,
  isTelemetryRequestUrl,
} from "./application-read-request-policy";

const SEND_NETWORK_QUIET_MS = 1_000;
const MAX_RESPONSE_TEXT_CHARS = 256 * 1024;
const NON_VISIBLE_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "svg",
  "template",
  "iframe",
  "noframes",
  "noembed",
]);
type ResponseTextRegion = "title" | "alert" | "body";
// The live press owns its responses until finish. The form watcher can still
// report an answer arriving afterwards, even for a request the press started.
const activeSendRequests = new WeakSet<Request>();

function canCarryAction(request: Request): boolean {
  return ["fetch", "xhr", "document", "other"].includes(request.resourceType());
}

/** Keep whatever evidence arrived before the window ended or the person stopped. */
async function waitForEvidence(
  page: Page,
  ready: Promise<unknown>,
  waitMs: number,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted || page.isClosed?.()) return;
  let end!: () => void;
  const stopped = new Promise<void>((resolve) => {
    end = resolve;
  });
  const timer = setTimeout(end, waitMs);
  page.on("close", end);
  page.on("crash", end);
  signal?.addEventListener("abort", end, { once: true });
  try {
    await Promise.race([ready, stopped]);
  } finally {
    clearTimeout(timer);
    page.off("close", end);
    page.off("crash", end);
    signal?.removeEventListener("abort", end);
  }
}

function requestUrl(request: Request): URL | null {
  const url = URL.parse(request.url());
  return url?.host && (url.protocol === "http:" || url.protocol === "https:")
    ? url
    : null;
}

function requestFacts(request: Request, url: URL): SubmissionActionRequest {
  return {
    method: request.method(),
    host: url.host,
    path: String(traceSafe(url.origin + url.pathname)).slice(url.origin.length),
    status: null,
    failure: null,
    finalSubmit: false,
  };
}

function isFormMutation(request: Request, url: URL): boolean {
  return (
    ["POST", "PUT", "PATCH"].includes(request.method()) &&
    !isTelemetryRequestUrl(url.href) &&
    !isGraphQlReadBody(request.postData?.())
  );
}

function appendResponseText(
  region: { text: string; limit: number; truncated: boolean },
  next: string,
): void {
  if (region.truncated) return;
  const part = next.replace(/\s+/gu, " ").trim();
  if (!part) return;
  const joined = region.text ? `${region.text} ${part}` : part;
  region.truncated = joined.length > region.limit;
  if (region.truncated) {
    const prefix = joined
      .slice(0, region.limit - 1)
      .replace(/[\uD800-\uDBFF]$/u, "");
    region.text = `${prefix.replace(/\s+\S*$/u, "") || prefix}…`;
  } else region.text = joined;
}

function summarizeHtmlResponse(markup: string): string {
  // Parse on the host so a navigating document or a Trusted Types policy
  // cannot interfere with reading the response already received.
  const pending: Array<{
    node: DefaultTreeAdapterTypes.Node;
    region: ResponseTextRegion | "head";
  }> = [{ node: parse(markup), region: "body" }];
  const text = {
    title: { text: "", limit: 512, truncated: false },
    alert: { text: "", limit: 4096, truncated: false },
    body: { text: "", limit: 8192, truncated: false },
  };
  let sawTitle = false;
  while (pending.length) {
    const { node, region: parentRegion } = pending.pop()!;
    let region = parentRegion;
    if (defaultTreeAdapter.isElementNode(node)) {
      const attr = (name: string) =>
        node.attrs.find((entry) => entry.name === name)?.value;
      const style = attr("style") ?? "";
      if (
        NON_VISIBLE_TAGS.has(node.tagName) ||
        attr("hidden") !== undefined ||
        attr("aria-hidden")?.trim().toLowerCase() === "true" ||
        /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/iu.test(
          style,
        )
      )
        continue;
      if (node.tagName === "title") {
        if (sawTitle) continue;
        sawTitle = true;
        region = "title";
      } else if (node.tagName === "head") {
        region = "head";
      } else if (
        region === "body" &&
        (attr("role") === "alert" ||
          attr("role") === "alertdialog" ||
          attr("aria-live") === "assertive")
      ) {
        region = "alert";
      }
    }
    if (defaultTreeAdapter.isTextNode(node) && region !== "head")
      appendResponseText(text[region], node.value);
    if ("childNodes" in node)
      for (let i = node.childNodes.length - 1; i >= 0; i--)
        pending.push({ node: node.childNodes[i]!, region });
  }
  return [text.title.text, text.alert.text, text.body.text]
    .filter(Boolean)
    .join("\n");
}

async function readResponseText(page: Page, response: Response) {
  const header = response.headers()["content-type"];
  const contentType = header?.split(";", 1)[0]?.trim().toLowerCase();
  const body = await readPageMutationResponseText(page, response);
  const html =
    contentType === "text/html" ||
    contentType === "application/xhtml+xml" ||
    /^\s*(?:<!--|<!doctype\s+html\b|<(?:html|head|body|title|main|div|h[1-6]|p|script|style|noscript|svg|template|iframe|noframes|noembed)(?:\s|\/?>))/iu.test(
      body,
    );
  if (html) return String(traceSafe(summarizeHtmlResponse(body)));
  if (body.includes("\0")) return undefined;
  const text = String(traceSafe(body));
  return text.length > MAX_RESPONSE_TEXT_CHARS
    ? `${text.slice(0, MAX_RESPONSE_TEXT_CHARS).trimEnd()}\n[Response body truncated]`
    : text;
}

/** Continue observing the form's own requests between presses and tool calls. */
export function watchFormMutations(
  page: Page,
  origin: string,
  isCurrent: () => boolean,
  fieldAction?: () => SubmissionFieldAction | undefined,
) {
  const pending = new Map<SubmissionActionRequest, Promise<void>>();
  const formRequests = new WeakMap<Request, SubmissionActionRequest>();
  const onRequest = (request: Request) => {
    const url = requestUrl(request);
    if (
      url?.origin !== origin ||
      !["POST", "PUT", "PATCH", "DELETE"].includes(request.method()) ||
      !canCarryAction(request) ||
      !isCurrent()
    )
      return;
    const entry = requestFacts(request, url);
    const action = fieldAction?.();
    if (action) entry.sourceAction = action;
    formRequests.set(request, entry);
  };
  const onResponse = (response: Response) => {
    const request = response.request();
    const entry = formRequests.get(request);
    // The original click observer already accounts for requests it marked.
    // Mark a later response before a fresh page read can use it as upload evidence.
    if (!entry || activeSendRequests.has(request)) return;
    const status = response.status();
    const skipBody = hasUnboundedOrNoBody(
      status,
      response.headers()["content-type"],
    );
    if (
      (!skipBody || status === 204 || status === 205) &&
      !entry.sourceAction &&
      isFormMutation(request, new URL(request.url()))
    ) {
      rememberApplicationSubmitRequest(request);
      entry.finalSubmit = true;
    }
    entry.status = status;
    if (skipBody) {
      pending.set(entry, Promise.resolve());
      return;
    }
    pending.set(
      entry,
      readResponseText(page, response)
        .then((text) => {
          if (text !== undefined) entry.responseText = text;
        })
        .catch(() => {
          // An unreadable response still has an observed status.
        }),
    );
  };
  const stop = () => {
    page.off("request", onRequest);
    page.off("response", onResponse);
    page.off("close", stop);
  };
  if (!page.isClosed()) {
    page.on("request", onRequest);
    page.on("response", onResponse);
    page.on("close", stop);
  }
  return {
    stop,
    flush: async (signal?: AbortSignal): Promise<SubmissionActionRequest[]> => {
      const batch = [...pending];
      pending.clear();
      if (batch.length && !page.isClosed())
        await waitForEvidence(
          page,
          Promise.all(batch.map(([, read]) => read)),
          PAGE_CONNECTION_IDLE_MS,
          signal,
        );
      return batch.map(([entry]) => ({ ...entry }));
    },
  };
}

/** Observe a press without deciding what it means or changing its execution. */
export function watchPagePress(
  page: Page,
  options?: { applicationSend: boolean; applicationOrigin?: string },
): { finish: (signal?: AbortSignal) => Promise<ApplyClickFacts> } {
  const readPage = () => {
    try {
      const url = new URL(page.url());
      return { origin: url.origin, safePath: url.pathname };
    } catch {
      return { origin: null, safePath: null };
    }
  };
  const pageBefore = readPage();
  const requests: SubmissionActionRequest[] = [];
  const byRequest = new Map<Request, SubmissionActionRequest>();
  const sendMutations = new Set<SubmissionActionRequest>();
  const inFlight = new Set<Request>();
  const readingError = new Set<Request>();
  let changed = () => {};
  const openingRequests = new Set<Request>();
  let openingUntil = Infinity;
  let followupsUntil = Infinity;
  const complete = (request: Request) => {
    if (openingRequests.delete(request))
      followupsUntil = Date.now() + SEND_NETWORK_QUIET_MS;
    if (inFlight.delete(request)) changed();
  };
  const onRequest = (request: Request) => {
    const url = requestUrl(request);
    if (!url) return;
    const entry = requestFacts(request, url);
    requests.push(entry);
    byRequest.set(request, entry);
    if (!canCarryAction(request)) return;
    const mutation = !["GET", "HEAD", "OPTIONS"].includes(entry.method);
    if (options?.applicationSend && mutation) {
      activeSendRequests.add(request);
      rememberApplicationSubmitRequest(request);
      if (
        url.origin === (options.applicationOrigin ?? pageBefore.origin) &&
        isFormMutation(request, url)
      )
        sendMutations.add(entry);
    }
    // Requests from the press can unlock a follow-up POST. Give those
    // initial requests a quiet window after completion. Later polls and
    // their replies cannot keep opening new observation windows.
    const now = Date.now();
    const opening = options?.applicationSend && now < openingUntil;
    if (opening) openingRequests.add(request);
    if (
      opening ||
      (mutation && (openingRequests.size > 0 || now < followupsUntil))
    ) {
      inFlight.add(request);
      changed();
    }
  };
  const onResponse = (response: Response) => {
    const request = response.request();
    const entry = byRequest.get(request);
    if (!entry) return;
    const status = response.status();
    entry.status = status;
    if (!canCarryAction(request)) return;
    if (hasUnboundedOrNoBody(status, response.headers()["content-type"])) {
      if (status !== 204 && status !== 205) sendMutations.delete(entry);
      complete(request);
    } else if (
      status >= 400 &&
      !["GET", "HEAD", "OPTIONS"].includes(entry.method)
    ) {
      readingError.add(request);
      void readResponseText(page, response)
        .then(
          (text) => {
            if (text !== undefined) entry.responseText = text;
          },
          () => {
            /* Only the status is known. */
          },
        )
        .finally(() => {
          readingError.delete(request);
          complete(request);
        });
    } else if (!options?.applicationSend) {
      complete(request);
    }
  };
  const onFailure = (request: Request) => {
    const entry = byRequest.get(request);
    if (entry) entry.failure = request.failure()?.errorText ?? "failed";
    complete(request);
  };
  const onFinished = (request: Request) => {
    if (!readingError.has(request)) complete(request);
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onFailure);
  page.on("requestfinished", onFinished);
  return {
    finish: async (signal) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const send = options?.applicationSend;
      openingUntil = followupsUntil = Date.now() + SEND_NETWORK_QUIET_MS;
      // An ordinary click only collects outstanding writes already observed.
      if (!send) page.off("request", onRequest);
      try {
        if (send || inFlight.size) {
          const settled = new Promise<void>((resolve) => {
            changed = () => {
              clearTimeout(timer);
              if (inFlight.size) return;
              if (send)
                timer = setTimeout(
                  resolve,
                  Math.max(0, followupsUntil - Date.now()),
                );
              else resolve();
            };
            changed();
          });
          await waitForEvidence(
            page,
            settled,
            send ? PAGE_CONNECTION_IDLE_MS : SEND_NETWORK_QUIET_MS,
            signal,
          );
        }
      } finally {
        clearTimeout(timer);
        changed = () => {};
        page.off("request", onRequest);
        page.off("response", onResponse);
        page.off("requestfailed", onFailure);
        page.off("requestfinished", onFinished);
        if (send)
          for (const request of byRequest.keys())
            activeSendRequests.delete(request);
      }
      const pageAfter = readPage();
      for (const entry of sendMutations)
        entry.finalSubmit = entry.status !== null && entry.failure === null;
      return {
        pageBefore,
        pageAfter,
        urlChanged:
          pageBefore.origin !== pageAfter.origin ||
          pageBefore.safePath !== pageAfter.safePath,
        requestsAfterClick: requests.map((entry) => ({ ...entry })),
      };
    },
  };
}
