import type { BrowserSessionState } from "@nestor/contracts";
import { ApplicationNavigationError } from "../../page/application-navigation-error";

const NAVIGATION_CONNECTION_FAILURE_RE =
  /ERR_(?:CONNECTION_REFUSED|CONNECTION_RESET|CONNECTION_TIMED_OUT|NAME_NOT_RESOLVED|INTERNET_DISCONNECTED)|\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT)\b/iu;

/** Keep a healthy browser usable when only the requested site is unreachable. */
export function classifyBrowserNavigationFailure(
  detail: string,
): Pick<BrowserSessionState, "status" | "label" | "detail"> {
  if (NAVIGATION_CONNECTION_FAILURE_RE.test(detail)) {
    return {
      status: "ready",
      label: "Browser open",
      detail:
        "The browser is open, but the requested site could not be reached. Check the connection or site, then try again.",
    };
  }
  return {
    status: "blocked",
    label: "Browser navigation failed",
    detail,
  };
}

export const MAX_PRE_NAVIGATION_TARGET_RETRIES = 2;

export function isTransientPreNavigationTargetError(error: unknown): boolean {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current != null; depth++) {
    if (current instanceof Error) {
      if (current.message) messages.push(current.message);
      if (
        current instanceof ApplicationNavigationError &&
        current.diagnosticDetail
      ) {
        messages.push(current.diagnosticDetail);
      }
      current = current.cause;
    } else {
      if (typeof current === "string") messages.push(current);
      break;
    }
  }
  return messages.some((message) =>
    /target closed|target page, context or browser has been closed|session closed|page closed|new browser page closed before it was ready|browser session is no longer available|browser target is not owned by this connection|browser connection closed/i.test(
      message,
    ),
  );
}

export function waitForPreNavigationSettle(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        signal?.reason instanceof Error
          ? signal.reason
          : new Error("Cancelled"),
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
