import type { Request } from "playwright";

const applicationSubmitRequests = new WeakSet<Request>();

/** A model-designated Send carries the whole form, not an upload verdict. */
export function rememberApplicationSubmitRequest(request: Request): void {
  applicationSubmitRequests.add(request);
}

export function isApplicationSubmitRequest(request: Request): boolean {
  return applicationSubmitRequests.has(request);
}
