import {
  sanitizeDurableMailboxEvidence,
  traceSafe,
  sanitizeRecordedUrl,
} from "@nestor/core/run-trace";

const MAX_FIT_EVIDENCE_CHARS = 300;

const RAW_MAILBOX_BLOCK_PATTERN =
  /(?:^|\n)\s*(?:[-_]{3,}\s*(?:original message|forwarded message)\s*[-_]{3,}|on\s+.{3,80}\bwrote\s*:|(?:from|sender|reply-to)\s*:[^\n]*@[^\n]*\n\s*(?:to|cc|date|subject)\s*:)/iu;

const EXTRA_EMAIL_HEADER_PATTERN =
  /(^|[\r\n|;(]\s*)(to|cc|bcc|delivered-to|return-path|message-id)\s*:\s*([^\r\n|;]+)/giu;

const EMBEDDED_URL_PATTERN = /\bhttps?:\/\/[^\s"'<>\\`]+/giu;

const EMAIL_ADDRESS_PATTERN =
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gu;

const VERIFICATION_CODE_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [
    /\b((?:verification|security|confirmation|sign[- ]?in|login|auth(?:entication)?|access|one[- ]?time|2fa|mfa|email)\s+(?:code|passcode|pin|token))\s*(?:is|:|=|#|-)?\s*(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,15}\b/giu,
    "$1 [code omitted]",
  ],
  [
    /\b(otp|passcode|pin)\s*(?:code\s*)?(?:is|:|=|#|-)?\s*(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,15}\b/giu,
    "$1 [code omitted]",
  ],
  [
    /\b(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,11}\s+(is\s+your\s+(?:verification|security|confirmation|one[- ]?time|sign[- ]?in|login|otp)\s+(?:code|passcode|pin))\b/giu,
    "[code omitted] $1",
  ],
  [
    /\b(enter|use|type)\s+(?:the\s+)?(?:(?:\d+[- ]digit\s+)?(?:verification|security|one[- ]?time|confirmation)\s+)?(code|otp|passcode|pin)\s*(?:is|:|=)?\s*(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,15}\b/giu,
    "$1 $2 [code omitted]",
  ],
  [/\b(code)\s*(?:is|:|=)\s*\d{4,8}\b/giu, "$1 [code omitted]"],
];

export function prepareFitEvidenceText(
  value: string,
  options?: { trackerBody?: boolean },
): string {
  const withoutScripts = value
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/giu, " ")
    .replace(/<[^>]+>/gu, " ");
  let text = withoutScripts;
  // Drop quoted mailbox reply lines (`> ...`) and raw pasted email/forwarded
  // message blocks in tracker bodies so mailbox excerpts never reach Fit.
  if (options?.trackerBody && RAW_MAILBOX_BLOCK_PATTERN.test(text)) {
    return "[mailbox text omitted]";
  }
  text = text.replace(/^\s*>.*$/gmu, "[mailbox text omitted]");
  text = text.replace(EMBEDDED_URL_PATTERN, (rawUrl) => {
    const trailing = rawUrl.match(/[.,;:!?)]+$/u)?.[0] ?? "";
    const candidate = trailing ? rawUrl.slice(0, -trailing.length) : rawUrl;
    const sanitized = sanitizeRecordedUrl(candidate);
    return sanitized
      ? `${sanitized}${trailing}`
      : `[mailbox address omitted]${trailing}`;
  });
  return sanitizeDurableMailboxEvidence(text);
}

export function finishFitEvidenceText(value: string): string {
  let text = value.replace(
    EXTRA_EMAIL_HEADER_PATTERN,
    "$1$2: [mailbox text omitted]",
  );
  for (const [pattern, replacement] of VERIFICATION_CODE_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(EMAIL_ADDRESS_PATTERN, "[email omitted]");
  text = text.replace(
    /(?:\[mailbox text omitted\]\s*){2,}/gu,
    "[mailbox text omitted] ",
  );
  return text;
}

export function compactFitEvidenceText(
  value: string,
  options?: { trackerBody?: boolean },
): string {
  return compactRedactedEvidence(
    String(traceSafe(prepareFitEvidenceText(value, options))),
  );
}

export function compactRedactedEvidence(value: string): string {
  const collapsed = finishFitEvidenceText(value).replace(/\s+/gu, " ").trim();
  if (collapsed.length <= MAX_FIT_EVIDENCE_CHARS) return collapsed;
  const cutoff = MAX_FIT_EVIDENCE_CHARS - 1;
  const trimmed = collapsed
    .slice(0, cutoff)
    .replace(/\s+\S*$/u, "")
    .trimEnd();
  return `${trimmed || collapsed.slice(0, cutoff).trimEnd()}…`;
}

export function sanitizeTrackerEventForFit(event: {
  kind: string;
  title: string;
  body: string | null;
}): string {
  const title = compactFitEvidenceText(event.title);
  if (!event.body?.trim()) return title;
  const body = compactFitEvidenceText(event.body, { trackerBody: true });
  if (!body) return title;
  return compactFitEvidenceText(title ? `${title}: ${body}` : body);
}
