import type {
  SubmissionActionRequest,
  SubmissionFieldAction,
} from "@nestor/contracts";
import type { Page, Request, Response } from "playwright";
import { hasUnboundedOrNoBody } from "../../page/network-response-shape";
import { PAGE_CONNECTION_IDLE_MS } from "../../page/browser-navigation";
import { rememberApplicationSubmitRequest } from "../submit-requests";
import {
  activeSendRequests,
  canCarryAction,
  waitForEvidence,
  requestUrl,
  requestFacts,
  isFormMutation,
  readResponseText,
} from "./request-facts";
import { isSameFormSiteOrigin } from "./form-site";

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
      !url ||
      !isSameFormSiteOrigin(url, origin) ||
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
