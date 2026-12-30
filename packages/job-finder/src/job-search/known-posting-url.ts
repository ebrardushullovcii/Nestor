import { type JobStore } from "@nestor/db/job-store";

const TRACKING_PARAMETERS = new Set([
  "_ga",
  "_gl",
  "fbclid",
  "gclid",
  "gh_src",
  "lever-source",
  "mc_cid",
  "mc_eid",
  "ref",
  "ref_src",
  "referrer",
  "source",
  "sourceid",
  "trackingid",
  "trk",
]);

const VOLATILE_SESSION_PARAMETERS = new Set([
  "dcr_sid",
  "session_id",
  "sessionid",
  "sid",
]);

const UUID_SEGMENT =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;

const CANONICAL_POSTING_TAIL_SEGMENTS = new Set([
  "application",
  "apply",
  "confirmation",
]);

function hasPostingIdentifierSegment(segment: string): boolean {
  if (UUID_SEGMENT.test(segment)) return true;
  if (/^\d+$/u.test(segment)) return true;
  if (/^[a-z0-9][a-z0-9_-]*$/iu.test(segment) && /\d/u.test(segment)) {
    if (/^(?:v\d{1,2}|step[_-]?\d+|page[_-]?\d+)$/iu.test(segment))
      return false;
    return true;
  }
  return false;
}

/**
 * Canonical URL normalizer aligned with `@nestor/db`'s `job_keys` (`url:...`)
 * storage format: strips credentials, non-SPA fragments, tracking params,
 * volatile session IDs, and trailing apply/application suffixes on requisition
 * URLs.
 */
export function normalizeKnownUrl(value: string): string {
  try {
    const url = new URL(value.trim());
    url.username = "";
    url.password = "";
    if (!url.hash.startsWith("#/") && !url.hash.startsWith("#!")) {
      url.hash = "";
    }
    const rawSegments = url.pathname
      .replace(/\/+$/u, "")
      .split("/")
      .filter(Boolean);
    const leafPostingSegment =
      rawSegments.length >= 2 &&
      CANONICAL_POSTING_TAIL_SEGMENTS.has(rawSegments.at(-1)!.toLowerCase())
        ? rawSegments.at(-2)
        : rawSegments.at(-1);
    const leafIsUuid =
      leafPostingSegment !== undefined && UUID_SEGMENT.test(leafPostingSegment);
    for (const name of [...url.searchParams.keys()]) {
      const lower = name.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMETERS.has(lower)) {
        url.searchParams.delete(name);
        continue;
      }
      if (VOLATILE_SESSION_PARAMETERS.has(lower)) {
        const values = url.searchParams.getAll(name);
        const isVolatileSession =
          leafIsUuid ||
          (values.length > 0 &&
            values.every((val) => UUID_SEGMENT.test(val.trim())));
        if (isVolatileSession) {
          url.searchParams.delete(name);
        }
      }
    }
    url.searchParams.sort();
    const segments = [...rawSegments];
    if (
      segments.length >= 3 &&
      CANONICAL_POSTING_TAIL_SEGMENTS.has(segments.at(-1)!.toLowerCase()) &&
      hasPostingIdentifierSegment(segments.at(-2)!)
    ) {
      segments.pop();
    }
    const normalizedSegments = segments.map((segment, index) =>
      index < segments.length - 1 || UUID_SEGMENT.test(segment)
        ? segment.toLowerCase()
        : segment,
    );
    const path = normalizedSegments.length
      ? `/${normalizedSegments.join("/")}`
      : "/";
    const host = url.host.toLowerCase().replace(/^www\.(?=[^/])/u, "");
    return `${host}${path}${url.search}${url.hash}`;
  } catch {
    return value.trim().toLowerCase();
  }
}

export function findJobIdByKnownUrl(
  findByKey: ReturnType<JobStore["sql"]>,
  normalizedUrl: string,
): { job_id: number } | undefined {
  const direct =
    (findByKey.get(`url:${normalizedUrl}`) as { job_id: number } | undefined) ??
    (findByKey.get(`alias:${normalizedUrl}`) as { job_id: number } | undefined);
  if (direct || normalizedUrl.startsWith("www.")) return direct;
  const wwwUrl = `www.${normalizedUrl}`;
  return (
    (findByKey.get(`url:${wwwUrl}`) as { job_id: number } | undefined) ??
    (findByKey.get(`alias:${wwwUrl}`) as { job_id: number } | undefined)
  );
}
