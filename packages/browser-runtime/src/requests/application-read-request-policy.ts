import { readGraphQlRequest } from "./graphql-request";

const TELEMETRY_HOST_SUFFIXES = [
  "google-analytics.com",
  "doubleclick.net",
  "segment.io",
  "mixpanel.com",
  "hotjar.com",
] as const;

const TELEMETRY_PATH_SEGMENT =
  /(?:^|\/)\/?(?:analytics|beacon|ping|rum)(?:\/|$)/iu;

const APPLICATION_FORM_FIELD_PATTERN =
  /(?:address|answer|city|country|email|firstname|fullname|lastname|name|phone|postal|question|resume|telephone|zipcode)/u;

/** Generic telemetry/monitoring request shapes that never represent a form submission. */
export function isTelemetryRequestUrl(
  value: string | null | undefined,
): boolean {
  if (!value) return false;
  let parsed: URL;
  try {
    parsed = new URL(value, "https://invalid.local");
  } catch {
    return false;
  }
  const hostname = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();
  const telemetrySubdomain =
    /^(?:analytics|beacon|metrics|rum|sa|telemetry)\./u.test(hostname);
  const trackingPixel = /(?:^|\/)(?:pixel|simple)(?:\.gif)?$/u.test(pathname);
  const pageViewSignal =
    parsed.searchParams.has("page_id") ||
    parsed.searchParams.get("type")?.toLowerCase() === "pageview";
  if (
    TELEMETRY_HOST_SUFFIXES.some(
      (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
    )
  ) {
    return true;
  }
  if (
    (hostname === "sentry.io" || hostname.endsWith(".sentry.io")) &&
    /(?:^|\/)(?:api\/\d+\/)?(?:envelope|store|minidump|security)(?:\/|$)/u.test(
      pathname,
    )
  ) {
    return true;
  }
  return (
    /(?:^|\/)page[-_]?views?\/?$/u.test(pathname) ||
    pathname === "/cdn-cgi/rum" ||
    pathname === "/cdn-cgi/beacon" ||
    (telemetrySubdomain && (trackingPixel || pageViewSignal)) ||
    TELEMETRY_PATH_SEGMENT.test(pathname)
  );
}

const SEGMENT_SPEC_CALLS = new Set([
  "track",
  "page",
  "identify",
  "screen",
  "group",
  "alias",
]);

/**
 * An event in an open analytics wire format, read from the payload itself: a
 * Snowplow self-describing envelope (`{"schema":"iglu:…","data":[…]}`) or a
 * Segment-spec call (track, page, identify, screen, group or alias, alone or
 * in a `batch`) that carries an anonymousId or messageId. Sites send these to
 * their own subdomains, so the host alone cannot tell them from a form send
 * (Wellfound's RudderStack `/v1/track` and Greenhouse's Snowplow `/tp2` were
 * both recorded as the application's final submit).
 */
export function isAnalyticsEventBody(
  bodyText: string | null | undefined,
): boolean {
  if (!bodyText) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return false;
  const record = parsed as Record<string, unknown>;
  if (
    typeof record.schema === "string" &&
    record.schema.startsWith("iglu:") &&
    "data" in record
  )
    return true;
  // First-party page-view events can also use a generic collection URL.
  // A form carrying a page URL alongside answers is still a mutation.
  if (
    (record.event === "pageview" ||
      record.event === "page_view" ||
      record.type === "pageview") &&
    (typeof record.url === "string" || typeof record.path === "string") &&
    !carriesApplicationFormFields(bodyText)
  )
    return true;
  const isSpecCall = (value: unknown): boolean => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return false;
    const call = value as Record<string, unknown>;
    return (
      typeof call.type === "string" &&
      SEGMENT_SPEC_CALLS.has(call.type) &&
      (typeof call.anonymousId === "string" ||
        typeof call.messageId === "string")
    );
  };
  return (
    isSpecCall(record) ||
    (Array.isArray(record.batch) &&
      record.batch.length > 0 &&
      record.batch.every(isSpecCall))
  );
}

/**
 * A GraphQL document whose every operation is a query. Mutations and
 * subscriptions, batched or not, are never reads.
 */
export function isGraphQlReadBody(
  bodyText: string | null | undefined,
): boolean {
  // The server runs the operation the parser sees; a query is a read.
  const operations = readGraphQlRequest(bodyText);
  return (
    operations !== null &&
    operations.every((operation) => operation.type === "query")
  );
}

function carriesApplicationFormFields(
  bodyText: string | null | undefined,
): boolean {
  if (!bodyText) return false;
  const normalizedFieldName = (value: string) =>
    value.toLowerCase().replace(/[^a-z0-9]+/gu, "");
  const isApplicationFieldName = (value: string) =>
    APPLICATION_FORM_FIELD_PATTERN.test(normalizedFieldName(value));

  if (/content-disposition\s*:\s*form-data/iu.test(bodyText)) {
    return true;
  }
  try {
    const containsApplicationField = (value: unknown): boolean => {
      if (Array.isArray(value)) {
        return value.some(containsApplicationField);
      }
      if (typeof value !== "object" || value === null) {
        return false;
      }
      return Object.entries(value).some(
        ([key, nested]) =>
          isApplicationFieldName(key) || containsApplicationField(nested),
      );
    };
    if (containsApplicationField(JSON.parse(bodyText))) {
      return true;
    }
  } catch {
    // A non-JSON telemetry payload may still be safe by shape below.
  }
  if (!bodyText.includes("=")) return false;
  try {
    return [...new URLSearchParams(bodyText).keys()].some(
      isApplicationFieldName,
    );
  } catch {
    return false;
  }
}
