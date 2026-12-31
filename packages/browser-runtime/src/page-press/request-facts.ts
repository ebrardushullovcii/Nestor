import type { SubmissionActionRequest } from "@nestor/contracts";
import {
  createResponseTextCompactor,
  traceSafe,
  type HtmlElementLike,
  type HtmlTextLike,
} from "@nestor/core/run-trace";
import {
  defaultTreeAdapter,
  parse,
  type DefaultTreeAdapterTypes,
} from "parse5";
import type { Page, Request, Response } from "playwright";
import {
  isAnalyticsEventBody,
  isGraphQlReadBody,
  isTelemetryRequestUrl,
} from "../application-read-request-policy";
import { readPageMutationResponseText } from "../mutation-response/read-body";

export const { compactResponseText } = createResponseTextCompactor({
  parse,
  isElementNode: (node): node is HtmlElementLike =>
    defaultTreeAdapter.isElementNode(node as DefaultTreeAdapterTypes.Node),
  isTextNode: (node): node is HtmlTextLike =>
    defaultTreeAdapter.isTextNode(node as DefaultTreeAdapterTypes.Node),
});

// The live press owns its responses until finish. The form watcher can still
// report an answer arriving afterwards, even for a request the press started.
export const activeSendRequests = new WeakSet<Request>();

export function canCarryAction(request: Request): boolean {
  return ["fetch", "xhr", "document", "other"].includes(request.resourceType());
}

/** Keep whatever evidence arrived before the window ended or the person stopped. */
export async function waitForEvidence(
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

export function requestUrl(request: Request): URL | null {
  const url = URL.parse(request.url());
  return url?.host && (url.protocol === "http:" || url.protocol === "https:")
    ? url
    : null;
}

export function requestFacts(
  request: Request,
  url: URL,
): SubmissionActionRequest {
  return {
    method: request.method(),
    host: url.host,
    path: String(traceSafe(url.origin + url.pathname)).slice(url.origin.length),
    status: null,
    failure: null,
    finalSubmit: false,
  };
}

function requestBodyText(request: Request): string | null {
  try {
    return request.postData?.() ?? null;
  } catch {
    return null;
  }
}

export function isFormMutation(request: Request, url: URL): boolean {
  if (!["POST", "PUT", "PATCH"].includes(request.method())) return false;
  if (isTelemetryRequestUrl(url.href)) return false;
  const body = requestBodyText(request);
  return !isGraphQlReadBody(body) && !isAnalyticsEventBody(body);
}

export async function readResponseText(page: Page, response: Response) {
  const header = response.headers()["content-type"];
  const body = await readPageMutationResponseText(page, response);
  return compactResponseText(body, header);
}
