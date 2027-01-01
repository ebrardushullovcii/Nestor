import { type ApplicationDetails, type NeedsYouTask } from "@nestor/contracts";

/** A site as a person names it: its host, without "www.". */
export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./u, "") || null;
  } catch {
    return null;
  }
}

/** Questions belong to the employer. Browser steps belong to the site. */
export function actionSite(
  task:
    | (Pick<NeedsYouTask, "scope"> &
        Partial<Pick<NeedsYouTask, "kind" | "pageUrl" | "blockedUrl">>)
    | null,
  applications: readonly { company: string }[],
): string {
  // Read defensively: a partial record must not take the pane down.
  const origin = task?.scope?.siteOrigin || task?.pageUrl || task?.blockedUrl;
  const host = origin ? hostOf(origin) : null;
  const [first] = applications;
  if (host && (task?.kind !== "question" || task.blockedUrl)) return host;
  if (!first?.company.trim()) return host ?? "this application";
  const more = applications.length - 1;
  return more > 0 ? `${first.company} and ${more} more` : first.company;
}

const SECRET_QUERY_PARAM =
  /^(?:\w*[_-]?(?:token|secret|password|passwd|pwd|jwt|apikey|api[_-]?key|auth|signature|sig|session(?:[_-]?id)?|credential|cookie|csrf|xsrf|nonce|otp|passcode|pin|ticket|hash|policy|key[_-]?pair[_-]?id|expires|access[_-]?key|client[_-]?secret)|__?cf_chl_\w*|code|key|x-amz-(?:signature|credential|security-token)|x-goog-(?:signature|credential)|googleaccessid|activation\w*|verification\w*|verify\w*|confirm\w*|reset\w*|magic\w*|invit\w*)$/iu;

const JWT_PARAM_VALUE =
  /^eyJ[A-Za-z0-9_-]{4,}\.eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}$/u;

const UUID_PARAM_VALUE =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/iu;

function isOpaqueSecretParamValue(value: string): boolean {
  const trimmed = value.trim();
  if (JWT_PARAM_VALUE.test(trimmed)) return true;
  if (trimmed.length < 32 || UUID_PARAM_VALUE.test(trimmed)) return false;
  if (
    !/^[A-Za-z0-9._~+/=-]+$/u.test(trimmed) ||
    !/[a-z]/u.test(trimmed) ||
    !/[A-Z]/u.test(trimmed) ||
    !/\d/u.test(trimmed)
  ) {
    return false;
  }
  const charClass = (c: string) => (c >= "a" ? 0 : c >= "A" ? 1 : 2);
  let pairs = 0;
  let changes = 0;
  for (const run of trimmed.split(/[^A-Za-z0-9]+/u)) {
    if (run.length < 2) continue;
    for (let i = 1; i < run.length; i += 1) {
      pairs += 1;
      if (charClass(run.charAt(i)) !== charClass(run.charAt(i - 1))) {
        changes += 1;
      }
    }
  }
  return pairs >= 24 && changes / pairs >= 0.35;
}

function parseWebUrl(url: string | null | undefined): URL | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed
      : null;
  } catch {
    return null;
  }
}

function safeWebUrl(url: string | null | undefined): string | null {
  const parsed = parseWebUrl(url);
  if (!parsed) return null;
  parsed.username = "";
  parsed.password = "";
  parsed.hash = "";
  const entries = [...parsed.searchParams.entries()];
  const safeEntries: [string, string][] = [];
  let changed = false;
  for (const [name, value] of entries) {
    if (
      SECRET_QUERY_PARAM.test(name.trim()) ||
      isOpaqueSecretParamValue(value)
    ) {
      changed = true;
      continue;
    }
    safeEntries.push([name, value]);
  }
  if (changed) {
    for (const key of new Set(entries.map(([name]) => name))) {
      parsed.searchParams.delete(key);
    }
    for (const [name, value] of safeEntries) {
      parsed.searchParams.append(name, value);
    }
  }
  return parsed.toString();
}

function hasSpecificPathOrQuery(url: string): boolean {
  const parsed = parseWebUrl(url);
  return Boolean(parsed && (parsed.pathname !== "/" || parsed.search));
}

/**
 * Full employer form URL for an in-Nestor CAPTCHA card: prefers the task's
 * recorded `pageUrl`, falls back to the waiting application's same-origin
 * `reviewCard.pageUrl` (covering cards saved before `pageUrl` was persisted on
 * CAPTCHA tasks), and finally `scope.siteOrigin`.
 */
export function captchaFormUrl(
  task: Pick<NeedsYouTask, "kind" | "scope" | "pageUrl">,
  record?: ApplicationDetails | null,
): string | null {
  if (task.kind !== "captcha") return null;
  const recorded = safeWebUrl(task.pageUrl);
  const rawOrigin = task.scope.siteOrigin.trim();
  const parsedOrigin = parseWebUrl(rawOrigin);
  const expectedOrigin = parsedOrigin?.origin ?? null;
  const reviewUrl = safeWebUrl(record?.reviewCard?.pageUrl);
  const sameOriginReview =
    reviewUrl &&
    (!expectedOrigin || parseWebUrl(reviewUrl)?.origin === expectedOrigin)
      ? reviewUrl
      : null;
  if (recorded && (hasSpecificPathOrQuery(recorded) || !sameOriginReview)) {
    return recorded;
  }
  if (sameOriginReview) return sameOriginReview;
  if (recorded) return recorded;
  return parsedOrigin ? rawOrigin : null;
}
