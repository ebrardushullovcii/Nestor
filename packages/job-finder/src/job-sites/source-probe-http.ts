import { createConnectionIdleTimeout } from "@nestor/core";
import {
  DiscoveryPageReadError,
  type ListingSearchReader,
} from "@nestor/contracts";

export const DEFAULT_PROBE_TIMEOUT_MS = 10_000;

export const PROBE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const STRONG_ANTI_BOT_BODY_PATTERNS: readonly {
  reason: string;
  pattern: RegExp;
}[] = [
  {
    reason: "body:cloudflare-challenge-platform",
    pattern: /\/cdn-cgi\/challenge-platform\b/iu,
  },
  {
    reason: "body:cloudflare-challenge-form",
    pattern: /\bid=["'](?:challenge-form|cf-chl-[^"']*)["']/iu,
  },
  {
    reason: "body:datadome-captcha",
    pattern: /geo\.captcha-delivery\.com/iu,
  },
  { reason: "body:perimeterx-captcha", pattern: /\bpx-captcha\b/iu },
  {
    reason: "body:challenge-title",
    pattern:
      /<title[^>]*>[^<]*(?:just a moment|attention required|access denied|robot check|verify you are human|security check|one more step)[^<]*<\/title>/iu,
  },
];

const BLOCKED_STATUS_ANTI_BOT_PATTERNS: readonly {
  reason: string;
  pattern: RegExp;
}[] = [
  ...STRONG_ANTI_BOT_BODY_PATTERNS,
  {
    reason: "body:cloudflare-turnstile",
    pattern: /challenges\.cloudflare\.com\/turnstile/iu,
  },
  { reason: "body:cloudflare-turnstile", pattern: /\bcf-turnstile\b/iu },
  { reason: "body:datadome", pattern: /\bdatadome\b/iu },
  { reason: "body:verify-human", pattern: /\bverify you are human\b/iu },
  {
    reason: "body:enable-js-cookies",
    pattern: /\benable javascript and cookies to continue\b/iu,
  },
  { reason: "body:checking-browser", pattern: /\bchecking your browser\b/iu },
  {
    reason: "body:security-check",
    pattern: /\bplease complete the security check\b/iu,
  },
  { reason: "body:hcaptcha", pattern: /\bhcaptcha\b/iu },
  { reason: "body:recaptcha", pattern: /\bg-recaptcha\b/iu },
];

export function composeAbortSignals(
  first: AbortSignal,
  second?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  if (!second) {
    return { signal: first, cleanup: () => undefined };
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (first.aborted || second.aborted) {
    controller.abort();
    return { signal: controller.signal, cleanup: () => undefined };
  }
  first.addEventListener("abort", abort, { once: true });
  second.addEventListener("abort", abort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      first.removeEventListener("abort", abort);
      second.removeEventListener("abort", abort);
    },
  };
}

// Careers pages can put the entire list after large styles or hydration data.
// Keep reporting connection progress through the last chunk.
export async function readPageText(
  response: Response,
  onProgress: () => void,
): Promise<string> {
  if (!response.body) return response.text();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      onProgress();
      if (chunk.done) return text + decoder.decode();
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export function detectAntiBotResponse(
  statusCode: number,
  headers: Headers,
  body: string,
): { detected: boolean; reason: string | null } {
  const cfMitigated = headers.get("cf-mitigated")?.toLowerCase() ?? "";
  if (cfMitigated.includes("challenge")) {
    return { detected: true, reason: "header:cf-mitigated" };
  }
  const blockedStatus =
    statusCode === 403 || statusCode === 429 || statusCode === 503;
  if (blockedStatus && headers.get("x-datadome")) {
    return { detected: true, reason: "header:x-datadome" };
  }
  const patterns = blockedStatus
    ? BLOCKED_STATUS_ANTI_BOT_PATTERNS
    : STRONG_ANTI_BOT_BODY_PATTERNS;
  for (const entry of patterns) {
    if (entry.pattern.test(body)) {
      return { detected: true, reason: entry.reason };
    }
  }
  return { detected: false, reason: null };
}

export function createFetchFeedReader(
  timeoutMs: number,
  signal?: AbortSignal,
): ListingSearchReader {
  return {
    ...(signal ? { signal } : {}),
    readPage: async (url, options) => {
      const timeout = createConnectionIdleTimeout(
        options?.idleTimeoutMs ?? timeoutMs,
      );
      const composed = composeAbortSignals(
        timeout.signal,
        options?.signal ?? signal,
      );
      try {
        const jsonBody = options?.jsonQuery;
        const hasBody = Boolean(jsonBody);
        const response = await fetch(url, {
          method: hasBody ? "POST" : "GET",
          redirect: "follow",
          signal: composed.signal,
          headers: {
            Accept:
              "application/json, text/html, application/xhtml+xml;q=0.9, */*;q=0.8",
            "User-Agent": PROBE_USER_AGENT,
            ...(hasBody ? { "Content-Type": "application/json" } : {}),
          },
          ...(jsonBody ? { body: JSON.stringify(jsonBody) } : {}),
        });
        timeout.progress();
        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined);
          throw new DiscoveryPageReadError(
            response.status,
            response.url || url,
          );
        }
        const html = await readPageText(response, timeout.progress);
        return { html, finalUrl: response.url || url };
      } finally {
        composed.cleanup();
        timeout.cleanup();
      }
    },
  };
}
