import type {
  ApplyClickFacts,
  SubmissionActionRequest,
  SubmissionFieldAction,
} from "@nestor/contracts";
import { traceSafe } from "@nestor/core/run-trace";
import type { Page, Request, Response } from "playwright";
import { readPageMutationResponseText } from "./mutation-response-body";
import {
  isApplicationSubmitRequest,
  rememberApplicationSubmitRequest,
} from "./attachment-upload-ledger";
import { withPageConnectionLiveness } from "./browser-navigation";
import {
  isGraphQlReadBody,
  isTelemetryRequestUrl,
} from "./application-read-request-policy";

const SEND_NETWORK_QUIET_MS = 1_000;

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

async function readResponseText(page: Page, response: Response) {
  return String(traceSafe(await readPageMutationResponseText(page, response)));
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
      !["fetch", "xhr", "document", "other"].includes(request.resourceType()) ||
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
    if (!entry || isApplicationSubmitRequest(request)) return;
    if (
      !entry.sourceAction &&
      isFormMutation(request, new URL(request.url()))
    ) {
      rememberApplicationSubmitRequest(request);
      entry.finalSubmit = true;
    }
    entry.status = response.status();
    pending.set(
      entry,
      readResponseText(page, response)
        .then((text) => {
          entry.responseText = text;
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
        await withPageConnectionLiveness(
          page,
          () => Promise.all(batch.map(([, read]) => read)),
          signal,
        ).catch(() => undefined);
      return batch.map(([entry]) => ({ ...entry }));
    },
  };
}

/** Observe a press without deciding what it means or changing its execution. */
export function watchPagePress(
  page: Page,
  options?: { applicationSend: boolean; applicationOrigin?: string },
): { finish: () => Promise<ApplyClickFacts> } {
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
  const responseReads: Promise<void>[] = [];
  // A page may have to finish a challenge request before it starts the form
  // POST. Keep observing through that activity, then wait for a quiet window.
  const inFlight = new Set<Request>();
  let networkChanged = () => {};
  const readResponse = async (
    entry: SubmissionActionRequest,
    response: Response | null,
  ) => {
    if (!response) return;
    entry.status = response.status();
    if (entry.status >= 400)
      entry.responseText = await readResponseText(page, response);
  };
  const onRequest = (request: Request) => {
    const url = requestUrl(request);
    if (!url) return;
    const method = request.method();
    const mutation = !["GET", "HEAD", "OPTIONS"].includes(method);
    if (options?.applicationSend) {
      if (mutation) rememberApplicationSubmitRequest(request);
      if (
        mutation ||
        ["fetch", "xhr", "document"].includes(request.resourceType())
      ) {
        inFlight.add(request);
        networkChanged();
      }
    }
    const entry = requestFacts(request, url);
    if (
      options?.applicationSend &&
      url.origin === (options.applicationOrigin ?? pageBefore.origin) &&
      isFormMutation(request, url)
    )
      sendMutations.add(entry);
    requests.push(entry);
    byRequest.set(request, entry);
    // A fetch may answer after the click settles. Keep that request's answer
    // in the result too; response headers alone do not include its reason.
    if (mutation)
      responseReads.push(
        request
          .response()
          .then((response) => readResponse(entry, response))
          .catch(() => {
            /* An unreadable response has only its status/failure. */
          }),
      );
  };
  const onResponse = (response: Response) => {
    const entry = byRequest.get(response.request());
    if (!entry) return;
    entry.status = response.status();
  };
  const onFailure = (request: Request) => {
    const entry = byRequest.get(request);
    if (entry) entry.failure = request.failure()?.errorText ?? "failed";
  };
  const onFinished = (request: Request) => {
    if (inFlight.delete(request)) networkChanged();
  };
  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onFailure);
  if (options?.applicationSend) {
    page.on("requestfinished", onFinished);
    page.on("requestfailed", onFinished);
  }
  return {
    finish: async () => {
      try {
        if (options?.applicationSend) {
          let stopWaiting = () => {};
          await withPageConnectionLiveness(
            page,
            (signal) =>
              new Promise<void>((resolve) => {
                let timer: ReturnType<typeof setTimeout> | undefined;
                const stop = () => {
                  clearTimeout(timer);
                  signal.removeEventListener("abort", stop);
                  networkChanged = () => {};
                  resolve();
                };
                stopWaiting = stop;
                networkChanged = () => {
                  clearTimeout(timer);
                  if (inFlight.size === 0)
                    timer = setTimeout(stop, SEND_NETWORK_QUIET_MS);
                };
                signal.addEventListener("abort", stop, { once: true });
                networkChanged();
              }),
          )
            .catch(() => undefined)
            .finally(() => stopWaiting());
        }
      } finally {
        page.off("request", onRequest);
        if (options?.applicationSend) {
          page.off("requestfinished", onFinished);
          page.off("requestfailed", onFinished);
        }
      }
      try {
        if (responseReads.length)
          await withPageConnectionLiveness(page, () =>
            Promise.all(responseReads),
          ).catch(() => undefined);
      } finally {
        page.off("response", onResponse);
        page.off("requestfailed", onFailure);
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
        requestsAfterClick: requests,
      };
    },
  };
}
