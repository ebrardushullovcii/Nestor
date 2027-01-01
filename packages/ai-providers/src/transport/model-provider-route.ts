import { isOpenCodeBaseUrl } from "../model-requests/model-request-identity";
import { modelCredentialId } from "../provider-routing/ai-provider-access-state";
import type { PerformModelRequestInput } from "./model-request-options";
import type { ModelRequestHttpError } from "./model-request-errors";

/**
 * A rejected key, or an account out of funds, does not start working
 * mid-session. After a 401 or 402 the same endpoint and credentials are not
 * asked again for a while; every request
 * in that time fails at once with the same error. An expired key otherwise
 * met 140 requests from one small search (each listing read, fit batch and
 * full read failing in turn), and retried them on the next search.
 */
export const MODEL_AUTH_FAILURE_PAUSE_MS = 5 * 60_000;

interface ProviderRoute {
  retryAt: number;
  active: number;
  capacity: number;
  reportedLimit: number;
  generation: number;
  successes: number;
  consecutiveFailures: number;
  slotWaiters: Set<() => void>;
}

// One provider route's cooldown and working capacity are shared by apply,
// search, fit and documents, including OpenCode's alternate API paths.
const providerRoutes = new WeakMap<typeof fetch, Map<string, ProviderRoute>>();

export function providerRoute(
  fetchImpl: typeof fetch,
  input: PerformModelRequestInput,
): ProviderRoute {
  let routes = providerRoutes.get(fetchImpl);
  if (!routes) {
    routes = new Map();
    providerRoutes.set(fetchImpl, routes);
  }
  const key = `${isOpenCodeBaseUrl(input.url) ? originOf(input.url) : input.url}\0${modelCredentialId(input.url, input.headers)}\0${typeof input.body.model === "string" ? input.body.model : ""}`;
  let route = routes.get(key);
  if (!route) {
    route = {
      retryAt: 0,
      active: 0,
      capacity: Infinity,
      reportedLimit: Infinity,
      generation: 0,
      successes: 0,
      consecutiveFailures: 0,
      slotWaiters: new Set(),
    };
    routes.set(key, route);
  }
  return route;
}

export function noteRouteFailure(
  route: ProviderRoute,
  generation: number,
  rateLimitError?: ModelRequestHttpError,
): void {
  if (rateLimitError) {
    const advertised = Number(
      /concurrency limit for this model \(current limit:\s*(\d+)\)/iu.exec(
        rateLimitError.message,
      )?.[1],
    );
    if (Number.isSafeInteger(advertised) && advertised > 0) {
      route.reportedLimit = advertised;
      route.capacity = Math.min(route.capacity, advertised);
    }
  }
  // Several in-flight requests can report the same saturation or outage.
  // Back off once for that group, leaving peers queued behind a recovery probe.
  if (generation !== route.generation) return;
  route.capacity = Math.max(
    1,
    Math.floor(Math.min(route.capacity, route.active) / 2),
  );
  route.generation++;
  route.successes = 0;
  route.consecutiveFailures++;
}

export function releaseProviderSlot(
  route: ProviderRoute,
  generation: number,
  succeeded: boolean,
): void {
  route.active--;
  if (succeeded) {
    route.consecutiveFailures = 0;
  }
  if (
    succeeded &&
    generation === route.generation &&
    route.capacity < route.reportedLimit
  ) {
    route.successes++;
    if (route.successes >= route.capacity) {
      route.capacity++;
      route.successes = 0;
    }
  }
  if (route.active < route.capacity)
    for (const wake of route.slotWaiters) wake();
}

export function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}
