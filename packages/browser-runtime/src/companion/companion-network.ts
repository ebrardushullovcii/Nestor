import type {
  ApplyClickFacts,
  SubmissionActionRequest,
  SubmissionFieldAction,
} from "@nestor/contracts";
import { traceSafe } from "@nestor/core/run-trace";
import { isSameFormSiteOrigin } from "../page-press-facts";
import type { CompanionCdpEvent } from "./companion-transport";

export function safePage(url: string) {
  const parsed = URL.parse(url);
  return parsed && ["https:", "http:"].includes(parsed.protocol)
    ? { origin: parsed.origin, safePath: parsed.pathname }
    : { origin: null, safePath: null };
}

export function clickFacts(
  before: string,
  after: string,
  requestsAfterClick: SubmissionActionRequest[],
): ApplyClickFacts {
  const pageBefore = safePage(before),
    pageAfter = safePage(after);
  return {
    pageBefore,
    pageAfter,
    requestsAfterClick,
    urlChanged:
      pageBefore.origin !== pageAfter.origin ||
      pageBefore.safePath !== pageAfter.safePath,
  };
}

type Watch = {
  origin?: string;
  send?: boolean;
  current?: () => boolean;
  fieldAction?: (() => SubmissionFieldAction | undefined) | undefined;
};

/** CDP request ids are scoped to a target and reused across redirects. */
export class CompanionNetwork {
  mutations = 0;
  mainDocumentStatus: number | null = null;
  private readonly listeners = new Set<(event: CompanionCdpEvent) => void>();
  private sending = 0;

  event(event: CompanionCdpEvent, isMainFrame = true) {
    if (event.method === "Network.requestWillBeSent") {
      const request = event.params.request as { method: string };
      if (!["GET", "HEAD", "OPTIONS"].includes(request.method))
        this.mutations++;
    } else if (
      event.method === "Network.responseReceived" &&
      !event.sessionId &&
      isMainFrame &&
      event.params.type === "Document"
    ) {
      const status = (
        event.params.response as { status?: unknown } | undefined
      )?.status;
      if (typeof status === "number" && Number.isFinite(status))
        this.mainDocumentStatus = status;
    }
    for (const listener of this.listeners) listener(event);
  }

  watch(options: Watch) {
    const active = new Map<string, SubmissionActionRequest>();
    const observed: SubmissionActionRequest[] = [];
    if (options.send) this.sending++;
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
        if (
          !["XHR", "Fetch", "Document", "Other"].includes(String(params.type))
        )
          return;
        const request = params.request as { url: string; method: string };
        const url = URL.parse(request.url);
        if (!url?.host || !["https:", "http:"].includes(url.protocol)) return;
        const mutation = !["GET", "HEAD", "OPTIONS"].includes(request.method);
        const related = isSameFormSiteOrigin(url, options.origin);
        if (
          options.current &&
          (this.sending || !mutation || !related || !options.current())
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
    this.listeners.add(receive);
    return {
      stop: () => {
        if (this.listeners.delete(receive) && options.send) this.sending--;
      },
      flush: () =>
        Promise.resolve(observed.splice(0).map((entry) => ({ ...entry }))),
    };
  }
}
