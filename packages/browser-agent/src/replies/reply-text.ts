import {
  isOpaqueUrlSecretValue,
  isVerificationMailboxUrl,
  sanitizeDurableMailboxEvidence,
  sanitizeRecordedUrl,
  traceSafe,
} from "@nestor/core/run-trace";

const MAILBOX_URL_RE = /\bhttps?:\/\/[^\s"'<>\\`]+/giu;

const EMAIL_ADDRESS_RE =
  /\b[^\s@<>()[\],;:"']+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu;

const URL_WITH_SCHEME_RE = /^https?:\/\/\S+$/iu;

export function originOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const parsed = URL.parse(url);
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    return null;
  }
  return parsed.origin.toLowerCase();
}

export function isAllowedMailboxUrl(
  url: string,
  allowedOrigins: ReadonlySet<string>,
): boolean {
  const origin = originOf(url);
  return origin !== null && allowedOrigins.has(origin);
}

function stripPrivateUrls(
  text: string,
  mailboxOrigins: ReadonlySet<string>,
): string {
  return text.replace(MAILBOX_URL_RE, (rawUrl) => {
    const trailing = rawUrl.match(/[.,;:!?)]+$/u)?.[0] ?? "";
    const candidate = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
    const origin = originOf(candidate);
    if (
      isVerificationMailboxUrl(candidate) ||
      (origin !== null && mailboxOrigins.has(origin))
    ) {
      return `[mailbox address omitted]${trailing}`;
    }
    const safe = sanitizeRecordedUrl(candidate);
    if (!safe) return `[link omitted]${trailing}`;
    return `${safe}${trailing}`;
  });
}

function isPlaceholderOnly(value: string): boolean {
  const cleaned = value
    .replace(
      /\[(?:mailbox text|mailbox address|code|secret|link) omitted\]/giu,
      "",
    )
    .replace(/[\s.,;:!?()[\]"'—–-]+/gu, "");
  return cleaned.length === 0;
}

export function sanitizeReplyText(
  raw: string | null | undefined,
  mailboxOrigins: ReadonlySet<string>,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const urlsCleaned = stripPrivateUrls(trimmed, mailboxOrigins);
  const traced = String(traceSafe(urlsCleaned));
  const sanitized = sanitizeDurableMailboxEvidence(traced)
    .replace(EMAIL_ADDRESS_RE, (address) => {
      const at = address.lastIndexOf("@");
      return at >= 0 ? address.slice(at) : "[mailbox text omitted]";
    })
    .replace(/\s+/gu, " ")
    .trim();
  if (!sanitized || isPlaceholderOnly(sanitized)) return null;
  return sanitized;
}

const UNPROTECTED_SPAN_RE =
  /\bhttps?:\/\/[^\s"'<>\\`]+|\b[^\s@<>()[\],;:"']+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b|[^\s@<>()[\],;:"']*\.[A-Za-z]{2,}\/[^\s"'<>]*/giu;

const OMITTED_PLACEHOLDER_RE =
  /\[(?:mailbox text|mailbox address|code|secret|link|private link|private page) omitted\]/iu;

/**
 * Sanitizes text the person will read in their tracker. Role and employer
 * names the tracker already holds stay readable even when the mailbox shows
 * them verbatim. Wherever privacy scrubbing still had to cut something, the
 * affected sentence is dropped rather than shown with a placeholder.
 */
export function sanitizeVisibleReplyText(
  raw: string | null | undefined,
  mailboxOrigins: ReadonlySet<string>,
  knownFacts: readonly string[] = [],
): string | null {
  if (!raw) return null;
  const facts = [...new Set(knownFacts.map((fact) => fact.trim()))]
    .filter((fact) => fact.length >= 2)
    .sort((a, b) => b.length - a.length);
  // Private-use placeholders: no mailbox text contains them, and they hold no
  // digits a code redactor could mistake for a verification code.
  // Links and addresses keep their own redaction untouched.
  const originals: string[] = [];
  const protectFacts = (segment: string) => {
    let text = segment;
    for (const fact of facts) {
      const escaped = fact
        .replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
        .replace(/\s+/gu, "\\s+");
      text = text.replace(new RegExp(escaped, "giu"), (match) => {
        if (originals.length >= 0x100) return match;
        originals.push(match);
        return `\uE000${String.fromCharCode(0xe100 + originals.length - 1)}\uE001`;
      });
    }
    return text;
  };
  let protectedText = "";
  let cursor = 0;
  for (const match of raw.matchAll(UNPROTECTED_SPAN_RE)) {
    protectedText += protectFacts(raw.slice(cursor, match.index)) + match[0];
    cursor = match.index + match[0].length;
  }
  protectedText += protectFacts(raw.slice(cursor));
  const sanitized = sanitizeReplyText(protectedText, mailboxOrigins);
  if (!sanitized) return null;
  const restored = sanitized.replace(
    /\uE000([\uE100-\uE1FF])\uE001/gu,
    (_, mark: string) => originals[mark.charCodeAt(0) - 0xe100] ?? "",
  );
  if (!OMITTED_PLACEHOLDER_RE.test(restored)) return restored;
  const kept = restored
    .split(/(?<=[.!?])\s+/u)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !OMITTED_PLACEHOLDER_RE.test(sentence));
  const joined = kept.join(" ").trim();
  return joined && !isPlaceholderOnly(joined) ? joined : null;
}

export function sanitizeMeetingPlace(
  raw: string | null | undefined,
  mailboxOrigins: ReadonlySet<string>,
): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (URL_WITH_SCHEME_RE.test(trimmed)) {
    const origin = originOf(trimmed);
    if (
      isVerificationMailboxUrl(trimmed) ||
      (origin !== null && mailboxOrigins.has(origin))
    ) {
      return null;
    }
    const safeUrl = sanitizeRecordedUrl(trimmed);
    if (!safeUrl) return null;
    const parsed = URL.parse(safeUrl);
    if (!parsed) return null;
    try {
      const decodedPath = decodeURIComponent(parsed.pathname);
      if (
        decodedPath.includes("@") ||
        decodedPath.split("/").some(isOpaqueUrlSecretValue)
      ) {
        return parsed.origin;
      }
    } catch {
      return parsed.origin;
    }
    const traced = String(traceSafe(safeUrl));
    if (
      traced.includes("[secret omitted]") ||
      traced.includes("[code omitted]")
    ) {
      return parsed.origin;
    }
    return traced;
  }
  return sanitizeReplyText(trimmed, mailboxOrigins);
}
