import type {
  SubmissionActionRequest,
  SubmissionFieldAction,
} from "@nestor/contracts";
import { traceSafe } from "@nestor/core/run-trace";

import type { CompanionCdpEvent } from "../companion-transport";
import type { NetworkState } from "./network-state";
import { trackUploadEvent } from "./track-uploads";
import { isSameFormSiteOrigin } from "../../requests/page-press/form-site";

export type Watch = {
  origin?: string;
  send?: boolean;
  current?: () => boolean;
  fieldAction?: (() => SubmissionFieldAction | undefined) | undefined;
};

export function noteNetworkEvent(
  net: NetworkState,
  event: CompanionCdpEvent,
  isMainFrame = true,
) {
  if (event.method === "Network.requestWillBeSent") {
    const request = event.params.request as { method: string };
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) net.mutations++;
  } else if (
    event.method === "Network.responseReceived" &&
    !event.sessionId &&
    isMainFrame &&
    event.params.type === "Document"
  ) {
    const status = (event.params.response as { status?: unknown } | undefined)
      ?.status;
    if (typeof status === "number" && Number.isFinite(status))
      net.mainDocumentStatus = status;
  }
  trackUploadEvent(net, event);
  for (const listener of net.listeners) listener(event);
}

export function watchRequests(net: NetworkState, options: Watch) {
  const active = new Map<string, SubmissionActionRequest>();
  const observed: SubmissionActionRequest[] = [];
  if (options.send) net.sending++;
  const receive = ({ method, params, sessionId }: CompanionCdpEvent) => {
    const key = `${sessionId ?? ""}:${String(params.requestId)}`;
    const previous = active.get(key);
    const finish = (status: number | null, failure: string | null = null) => {
      if (!previous) return;
      previous.status = status;
      previous.failure = failure;
      active.delete(key);
      if (options.current) observed.push(previous);
    };
    if (method === "Network.responseReceived") {
      finish((params.response as { status: number }).status);
    } else if (method === "Network.loadingFailed") {
      finish(
        null,
        (typeof params.errorText === "string"
          ? params.errorText
          : "Network error"
        ).slice(0, 120),
      );
    } else if (method === "Network.requestWillBeSent") {
      if (params.redirectResponse)
        finish((params.redirectResponse as { status: number }).status);
      if (!["XHR", "Fetch", "Document", "Other"].includes(String(params.type)))
        return;
      const request = params.request as { url: string; method: string };
      const url = URL.parse(request.url);
      if (!url?.host || !["https:", "http:"].includes(url.protocol)) return;
      const mutation = !["GET", "HEAD", "OPTIONS"].includes(request.method);
      const related = isSameFormSiteOrigin(url, options.origin);
      if (
        options.current &&
        (net.sending || !mutation || !related || !options.current())
      )
        return;
      const sourceAction = options.fieldAction?.();
      const entry: SubmissionActionRequest = {
        method: request.method,
        host: url.host,
        path:
          String(traceSafe(url.origin + url.pathname)).slice(
            url.origin.length,
          ) || "/",
        status: null,
        failure: null,
        finalSubmit:
          !!(options.send || options.current) &&
          related &&
          mutation &&
          !sourceAction,
        ...(sourceAction ? { sourceAction } : {}),
      };
      active.set(key, entry);
      if (!options.current) observed.push(entry);
    }
  };
  net.listeners.add(receive);
  return {
    stop: () => {
      if (net.listeners.delete(receive) && options.send) net.sending--;
    },
    flush: () =>
      Promise.resolve(observed.splice(0).map((entry) => ({ ...entry }))),
  };
}
